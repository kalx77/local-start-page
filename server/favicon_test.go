package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/kalx77/local-start-page/config"
)

// redirectTransport перенаправляет все исходящие запросы на тестовый сервер, сохраняя путь.
// При failHTTPS запросы по https завершаются ошибкой, как у сайта без TLS.
type redirectTransport struct {
	target    *url.URL
	failHTTPS bool
}

func (rt redirectTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if rt.failHTTPS && r.URL.Scheme == "https" {
		return nil, errors.New("connection refused")
	}
	r2 := r.Clone(r.Context())
	r2.URL.Scheme = rt.target.Scheme
	r2.URL.Host = rt.target.Host
	return http.DefaultTransport.RoundTrip(r2)
}

// fakeSite поднимает сервер, имитирующий сайт, и считает обращения к нему.
func fakeSite(t *testing.T, mux *http.ServeMux) (*http.Client, *int32) {
	t.Helper()
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		mux.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return &http.Client{Transport: redirectTransport{target: u}}, &hits
}

func faviconConfig(t *testing.T) string {
	t.Helper()
	return saveTestConfig(t, &config.Config{Groups: []config.Group{{
		Name:  "G",
		Links: []config.Link{{Name: "Ex", URL: "https://example.com/some/page"}},
	}}})
}

func getFavicon(t *testing.T, svc *faviconService, cfgPath, domain string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	svc.handler(cfgPath).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/favicon?domain="+domain, nil))
	return w
}

func TestFavicon_UsesIconFromHTML(t *testing.T) {
	site := http.NewServeMux()
	site.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`<html><head>
			<link rel="mask-icon" href="/mask.svg">
			<link rel="icon" type="image/png" href="/static/icon.png">
			</head></html>`))
	})
	site.HandleFunc("/static/icon.png", func(w http.ResponseWriter, r *http.Request) {
		w.Write(pngHeader)
	})
	client, _ := fakeSite(t, site)
	cfgPath := faviconConfig(t)
	svc := newFaviconService(t.TempDir(), client)

	w := getFavicon(t, svc, cfgPath, "example.com")
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("Content-Type: got %q, want image/png", ct)
	}
}

func TestFavicon_FallsBackToFaviconIco(t *testing.T) {
	ico := append([]byte{0, 0, 1, 0, 1, 0}, make([]byte, 16)...)
	site := http.NewServeMux()
	site.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.Write(ico) })
	client, _ := fakeSite(t, site)
	svc := newFaviconService(t.TempDir(), client)

	w := getFavicon(t, svc, faviconConfig(t), "example.com")
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
}

func TestFavicon_CachesOnDisk(t *testing.T) {
	site := http.NewServeMux()
	site.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.Write(pngHeader) })
	client, hits := fakeSite(t, site)
	dir := t.TempDir()
	svc := newFaviconService(dir, client)
	cfgPath := faviconConfig(t)

	getFavicon(t, svc, cfgPath, "example.com")
	before := atomic.LoadInt32(hits)
	w := getFavicon(t, svc, cfgPath, "example.com")
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
	if after := atomic.LoadInt32(hits); after != before {
		t.Errorf("second request hit the site again: %d → %d", before, after)
	}
	if _, err := os.Stat(filepath.Join(dir, "example.com.icon")); err != nil {
		t.Errorf("icon not cached: %v", err)
	}
}

func TestFavicon_NegativeCache(t *testing.T) {
	client, hits := fakeSite(t, http.NewServeMux())
	svc := newFaviconService(t.TempDir(), client)
	cfgPath := faviconConfig(t)

	w := getFavicon(t, svc, cfgPath, "example.com")
	if w.Code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", w.Code)
	}
	// Браузер должен кэшировать промах, чтобы не повторять запрос при каждом рендере
	if cc := w.Header().Get("Cache-Control"); cc == "" {
		t.Error("404 must be cacheable by the browser")
	}
	before := atomic.LoadInt32(hits)
	getFavicon(t, svc, cfgPath, "example.com")
	if after := atomic.LoadInt32(hits); after != before {
		t.Errorf("miss was not cached: %d → %d", before, after)
	}
}

func TestFavicon_RejectsNonImage(t *testing.T) {
	site := http.NewServeMux()
	site.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))
	})
	client, _ := fakeSite(t, site)
	svc := newFaviconService(t.TempDir(), client)

	if w := getFavicon(t, svc, faviconConfig(t), "example.com"); w.Code != http.StatusNotFound {
		t.Errorf("got %d, want 404", w.Code)
	}
}

func TestFavicon_OnlyHostsFromConfig(t *testing.T) {
	client, hits := fakeSite(t, http.NewServeMux())
	svc := newFaviconService(t.TempDir(), client)

	w := getFavicon(t, svc, faviconConfig(t), "internal.corp")
	if w.Code != http.StatusNotFound {
		t.Errorf("got %d, want 404", w.Code)
	}
	if atomic.LoadInt32(hits) != 0 {
		t.Error("server must not fetch hosts that are not in config")
	}
}

func TestFavicon_InvalidDomain(t *testing.T) {
	svc := newFaviconService(t.TempDir(), nil)
	for _, d := range []string{"", "..", "a/b", "../etc", "-bad.com", "a..b"} {
		w := getFavicon(t, svc, faviconConfig(t), url.QueryEscape(d))
		if w.Code != http.StatusBadRequest {
			t.Errorf("domain %q: got %d, want 400", d, w.Code)
		}
	}
}

func TestIconLinks(t *testing.T) {
	base, _ := url.Parse("https://example.com/")
	page := []byte(`
		<link rel="stylesheet" href="/a.css">
		<LINK REL='shortcut icon' HREF='/fav.ico'>
		<link href="https://cdn.example.com/i.png" rel="apple-touch-icon">
		<link rel="icon" href="/logo.svg">
		<link rel="icon" href="data:image/png;base64,AAA">
		<link rel=icon href=//static.example.com/x.png>`)
	got := iconLinks(base, page)
	want := []string{
		"https://example.com/fav.ico",
		"https://cdn.example.com/i.png",
		"https://static.example.com/x.png",
	}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("[%d] got %q, want %q", i, got[i], want[i])
		}
	}
}

func TestFavicon_HTTPOnlySiteUsesIconFromHTML(t *testing.T) {
	site := http.NewServeMux()
	site.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`<link rel="icon" href="/img/i.png">`))
	})
	site.HandleFunc("/img/i.png", func(w http.ResponseWriter, r *http.Request) { w.Write(pngHeader) })
	client, _ := fakeSite(t, site)
	client.Transport = redirectTransport{target: client.Transport.(redirectTransport).target, failHTTPS: true}
	svc := newFaviconService(t.TempDir(), client)

	w := getFavicon(t, svc, faviconConfig(t), "example.com")
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
}
