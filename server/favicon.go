package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/kalx77/local-start-page/config"
)

// faviconMaxBytes — предельный размер скачиваемой иконки или HTML-страницы.
const faviconMaxBytes = 512 << 10

// faviconTTL — срок жизни закэшированной иконки.
const faviconTTL = 7 * 24 * time.Hour

// faviconMissTTL — через сколько повторять попытку для сайта, у которого иконку найти не удалось.
const faviconMissTTL = 24 * time.Hour

// faviconFetchTimeout — общий таймаут на поиск иконки одного сайта.
const faviconFetchTimeout = 8 * time.Second

// errNoFavicon — у сайта не нашлось подходящей иконки.
var errNoFavicon = errors.New("favicon not found")

// hostnameRe — допустимое имя хоста: только [a-z0-9.-], без пустых меток. Делает имя безопасным для файла.
var hostnameRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$`)

// linkTagRe и attrRe — грубый разбор тегов <link> в HTML без внешних зависимостей.
var (
	linkTagRe = regexp.MustCompile(`(?is)<link\b[^>]*>`)
	relAttrRe = regexp.MustCompile(`(?is)\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
	hrefRe    = regexp.MustCompile(`(?is)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
)

// faviconService скачивает иконки сайтов напрямую с самих сайтов и кэширует их на диске,
// чтобы не раскрывать список закладок сторонним сервисам.
type faviconService struct {
	dir    string
	client *http.Client
	locks  sync.Map
}

// newFaviconService создаёт сервис с кэшем в каталоге dir.
func newFaviconService(dir string, client *http.Client) *faviconService {
	if client == nil {
		client = &http.Client{Timeout: faviconFetchTimeout}
	}
	return &faviconService{dir: dir, client: client}
}

// handler возвращает обработчик, отдающий иконку для ?domain=<host>.
// Разрешены только хосты из ссылок конфига, чтобы сервер не ходил по произвольным адресам.
func (f *faviconService) handler(configPath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		host := strings.ToLower(r.URL.Query().Get("domain"))
		if !hostnameRe.MatchString(host) {
			http.Error(w, "invalid domain", http.StatusBadRequest)
			return
		}
		cfg, err := config.Load(configPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if !configHasHost(cfg, host) {
			http.Error(w, "domain is not in config", http.StatusNotFound)
			return
		}

		data, err := f.get(r.Context(), host)
		if err != nil {
			w.Header().Set("Cache-Control", "max-age=3600")
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", http.DetectContentType(data))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "max-age=86400")
		w.Write(data)
	}
}

// get возвращает иконку из кэша или скачивает её. Запросы к одному хосту сериализуются.
func (f *faviconService) get(ctx context.Context, host string) ([]byte, error) {
	lock, _ := f.locks.LoadOrStore(host, &sync.Mutex{})
	mu := lock.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	iconPath := filepath.Join(f.dir, host+".icon")
	missPath := filepath.Join(f.dir, host+".miss")

	if info, err := os.Stat(iconPath); err == nil && time.Since(info.ModTime()) < faviconTTL {
		return os.ReadFile(iconPath)
	}
	if info, err := os.Stat(missPath); err == nil && time.Since(info.ModTime()) < faviconMissTTL {
		return nil, errNoFavicon
	}

	ctx, cancel := context.WithTimeout(ctx, faviconFetchTimeout)
	defer cancel()
	data, err := f.fetch(ctx, host)
	if err := os.MkdirAll(f.dir, 0755); err != nil {
		return nil, err
	}
	if err != nil {
		if errors.Is(err, errNoFavicon) {
			os.WriteFile(missPath, nil, 0644)
		}
		if stale, readErr := os.ReadFile(iconPath); readErr == nil {
			return stale, nil
		}
		return nil, err
	}
	os.Remove(missPath)
	if err := os.WriteFile(iconPath, data, 0644); err != nil {
		return nil, err
	}
	return data, nil
}

// fetch ищет иконку: сначала объявленную в HTML главной страницы (https, иначе http), затем /favicon.ico.
func (f *faviconService) fetch(ctx context.Context, host string) ([]byte, error) {
	var candidates []string
	for _, scheme := range []string{"https", "http"} {
		pageURL := scheme + "://" + host + "/"
		if page, err := f.download(ctx, pageURL); err == nil {
			base, _ := url.Parse(pageURL)
			candidates = append(candidates, iconLinks(base, page)...)
			break
		}
	}
	candidates = append(candidates, "https://"+host+"/favicon.ico", "http://"+host+"/favicon.ico")

	for _, u := range candidates {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		data, err := f.download(ctx, u)
		if err == nil && isRasterImage(data) {
			return data, nil
		}
	}
	return nil, errNoFavicon
}

// download выполняет GET и читает не больше faviconMaxBytes байт тела.
func (f *faviconService) download(ctx context.Context, u string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "local-start-page")
	resp, err := f.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GET %s: %s", u, resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, faviconMaxBytes))
}

// iconLinks извлекает из HTML ссылки на иконки (rel содержит "icon"), исключая SVG и mask-icon.
func iconLinks(base *url.URL, page []byte) []string {
	var out []string
	for _, tag := range linkTagRe.FindAll(page, -1) {
		rel := strings.ToLower(firstGroup(relAttrRe.FindSubmatch(tag)))
		if !strings.Contains(rel, "icon") || strings.Contains(rel, "mask-icon") {
			continue
		}
		href := strings.TrimSpace(firstGroup(hrefRe.FindSubmatch(tag)))
		if href == "" || strings.HasPrefix(href, "data:") {
			continue
		}
		ref, err := url.Parse(href)
		if err != nil {
			continue
		}
		abs := base.ResolveReference(ref)
		if abs.Scheme != "http" && abs.Scheme != "https" {
			continue
		}
		if strings.HasSuffix(strings.ToLower(abs.Path), ".svg") {
			continue
		}
		out = append(out, abs.String())
	}
	return out
}

// firstGroup возвращает первую непустую подгруппу совпадения регулярного выражения.
func firstGroup(m [][]byte) string {
	for _, g := range m[min(1, len(m)):] {
		if len(g) > 0 {
			return string(g)
		}
	}
	return ""
}

// isRasterImage сообщает, что данные — растровое изображение (SVG не отдаётся ради безопасности).
func isRasterImage(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	ct := http.DetectContentType(data)
	return strings.HasPrefix(ct, "image/") && ct != "image/svg+xml"
}

// configHasHost сообщает, что в конфиге есть ссылка на указанный хост.
func configHasHost(cfg *config.Config, host string) bool {
	for _, g := range cfg.Groups {
		for _, l := range g.Links {
			u, err := url.Parse(l.URL)
			if err == nil && strings.EqualFold(u.Hostname(), host) {
				return true
			}
		}
	}
	return false
}
