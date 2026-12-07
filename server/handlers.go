package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/kalx77/local-start-page/config"
)

// maxConfigBody — предельный размер тела POST /api/config.
const maxConfigBody = 1 << 20

// maxUploadBody — предельный размер загружаемого изображения фона (с запасом на multipart-обвязку).
const maxUploadBody = 32<<20 + 1<<20

// bgBaseName — имя файла фона без расширения; файл лежит рядом с конфигом.
const bgBaseName = "background"

// bgExts — расширения, под которыми может храниться фон.
var bgExts = []string{".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"}

func registerHandlers(mux *http.ServeMux, configPath string, webFS fs.FS) {
	fileServer := http.FileServer(http.FS(webFS))
	configDir := filepath.Dir(configPath)
	var writeMu sync.Mutex

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFileFS(w, r, webFS, "index.html")
			return
		}
		fileServer.ServeHTTP(w, r)
	})

	mux.HandleFunc("/api/config", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			data, err := os.ReadFile(configPath)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			cfg, err := config.Parse(data)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			w.Header().Set("ETag", etagOf(data))
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, cfg)

		case http.MethodPost:
			if !isJSONContentType(r.Header.Get("Content-Type")) {
				http.Error(w, "content type must be application/json", http.StatusUnsupportedMediaType)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxConfigBody)
			var cfg config.Config
			if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if err := cfg.Validate(); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			writeMu.Lock()
			etag, status, err := saveIfMatch(configPath, &cfg, r.Header.Get("If-Match"))
			writeMu.Unlock()
			if err != nil {
				http.Error(w, err.Error(), status)
				return
			}
			w.Header().Set("ETag", etag)
			w.WriteHeader(http.StatusNoContent)

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/upload/background", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxUploadBody)
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		defer r.MultipartForm.RemoveAll()
		file, _, err := r.FormFile("image")
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		defer file.Close()

		head := make([]byte, 512)
		n, err := io.ReadFull(file, head)
		if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		head = head[:n]
		ext := sniffImageExt(head)
		if ext == "" {
			http.Error(w, "unsupported image type (jpeg, png, gif, webp, avif)", http.StatusBadRequest)
			return
		}

		writeMu.Lock()
		err = replaceBackground(configDir, ext, io.MultiReader(bytes.NewReader(head), file))
		writeMu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}

		writeJSON(w, map[string]string{"url": "/bg?v=" + strconv.FormatInt(time.Now().UnixNano(), 10)})
	})

	favicons := newFaviconService(filepath.Join(configDir, "favicons"), nil)
	mux.HandleFunc("/api/favicon", favicons.handler(configPath))

	mux.HandleFunc("/bg", func(w http.ResponseWriter, r *http.Request) {
		for _, ext := range bgExts {
			p := filepath.Join(configDir, bgBaseName+ext)
			if _, err := os.Stat(p); err == nil {
				w.Header().Set("Cache-Control", "no-cache")
				http.ServeFile(w, r, p)
				return
			}
		}
		http.NotFound(w, r)
	})
}

// etagOf возвращает ETag для содержимого файла конфигурации.
func etagOf(data []byte) string {
	sum := sha256.Sum256(data)
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}

// saveIfMatch сохраняет конфиг, если ifMatch пуст или совпадает с ETag текущего файла.
// Возвращает ETag сохранённого файла; при конфликте — статус 412.
func saveIfMatch(path string, cfg *config.Config, ifMatch string) (string, int, error) {
	if ifMatch != "" && ifMatch != "*" {
		current, err := os.ReadFile(path)
		if err != nil {
			return "", http.StatusInternalServerError, err
		}
		if etagOf(current) != ifMatch {
			return "", http.StatusPreconditionFailed, errors.New("config was changed elsewhere, reload the page")
		}
	}
	if err := config.Save(path, cfg); err != nil {
		return "", http.StatusInternalServerError, err
	}
	saved, err := os.ReadFile(path)
	if err != nil {
		return "", http.StatusInternalServerError, err
	}
	return etagOf(saved), 0, nil
}

// replaceBackground записывает новый фон во временный файл и атомарно переименовывает его.
// Файлы фона с другими расширениями удаляются только после успешной записи нового.
func replaceBackground(dir, ext string, src io.Reader) error {
	tmp, err := os.CreateTemp(dir, "."+bgBaseName+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := io.Copy(tmp, src); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, 0644); err != nil {
		os.Remove(tmpName)
		return err
	}
	dst := filepath.Join(dir, bgBaseName+ext)
	if err := os.Rename(tmpName, dst); err != nil {
		os.Remove(tmpName)
		return err
	}
	for _, e := range bgExts {
		if e != ext {
			os.Remove(filepath.Join(dir, bgBaseName+e))
		}
	}
	return nil
}

// sniffImageExt определяет формат изображения по первым байтам и возвращает расширение файла.
// Для неподдерживаемых форматов возвращает пустую строку.
func sniffImageExt(head []byte) string {
	switch http.DetectContentType(head) {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	}
	if len(head) >= 12 && string(head[4:8]) == "ftyp" {
		if brand := string(head[8:12]); brand == "avif" || brand == "avis" {
			return ".avif"
		}
	}
	return ""
}

// isJSONContentType сообщает, что заголовок Content-Type указывает на application/json.
func isJSONContentType(ct string) bool {
	mt, _, err := mime.ParseMediaType(ct)
	return err == nil && mt == "application/json"
}

// writeJSON сериализует v в ответ с типом application/json и логирует ошибку записи.
func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("write json response: %v", err)
	}
}

// guard отсекает межсайтовые изменяющие запросы (CSRF) и, при loopbackOnly,
// запросы с чужим Host — защита от DNS rebinding.
func guard(next http.Handler, loopbackOnly bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if loopbackOnly && !isLoopbackHost(r.Host) {
			http.Error(w, "forbidden host", http.StatusForbidden)
			return
		}
		if !isSafeMethod(r.Method) && !isSameOrigin(r) {
			http.Error(w, "cross-origin request rejected", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isSafeMethod сообщает, что метод не изменяет состояние сервера.
func isSafeMethod(m string) bool {
	return m == http.MethodGet || m == http.MethodHead || m == http.MethodOptions
}

// isSameOrigin проверяет заголовки Sec-Fetch-Site и Origin. Запросы без Origin
// (curl, скрипты) пропускаются: браузер всегда отправляет Origin для POST.
func isSameOrigin(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && u.Host != "" && u.Host == r.Host
}

// isLoopbackHost сообщает, что значение заголовка Host указывает на localhost или loopback-адрес.
func isLoopbackHost(hostport string) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
