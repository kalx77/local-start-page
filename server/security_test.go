package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/kalx77/local-start-page/config"
)

// Минимальные заголовки поддерживаемых форматов изображений.
var (
	pngHeader  = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	jpegHeader = []byte("\xff\xd8\xff\xe0\x00\x10JFIF\x00")
	avifHeader = []byte("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00")
)

func newGuardedHandler(t *testing.T, cfgPath string, loopbackOnly bool) http.Handler {
	t.Helper()
	return NewHandler(cfgPath, testFS, loopbackOnly)
}

func postJSON(t *testing.T, h http.Handler, host, origin string, v any) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(v)
	req := httptest.NewRequest(http.MethodPost, "/api/config", bytes.NewReader(body))
	req.Host = host
	req.Header.Set("Content-Type", "application/json")
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func uploadRequest(t *testing.T, filename string, data []byte) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("image", filename)
	if err != nil {
		t.Fatal(err)
	}
	fw.Write(data)
	mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/upload/background", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

// ── Host / Origin ────────────────────────────────────────────────────────────

func TestGuard_RejectsForeignHost(t *testing.T) {
	h := newGuardedHandler(t, saveTestConfig(t, &config.Config{}), true)

	for _, host := range []string{"evil.example.com:1221", "192.168.1.10:1221"} {
		req := httptest.NewRequest(http.MethodGet, "/api/config", nil)
		req.Host = host
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Errorf("Host %s: got %d, want 403", host, w.Code)
		}
	}
}

func TestGuard_AllowsLoopbackHosts(t *testing.T) {
	h := newGuardedHandler(t, saveTestConfig(t, &config.Config{}), true)

	for _, host := range []string{"localhost:1221", "127.0.0.1:1221", "[::1]:1221", "localhost", "[::1]"} {
		req := httptest.NewRequest(http.MethodGet, "/api/config", nil)
		req.Host = host
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Errorf("Host %s: got %d, want 200", host, w.Code)
		}
	}
}

func TestGuard_AnyHostWhenNotLoopbackOnly(t *testing.T) {
	h := newGuardedHandler(t, saveTestConfig(t, &config.Config{}), false)

	req := httptest.NewRequest(http.MethodGet, "/api/config", nil)
	req.Host = "192.168.1.10:1221"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Errorf("got %d, want 200", w.Code)
	}
}

func TestGuard_RejectsCrossOriginPost(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{Background: "#000000"})
	h := newGuardedHandler(t, cfgPath, true)

	for _, origin := range []string{"http://evil.example.com", "null", "http://localhost:9999"} {
		w := postJSON(t, h, "localhost:1221", origin, config.Config{Background: "#ffffff"})
		if w.Code != http.StatusForbidden {
			t.Errorf("Origin %s: got %d, want 403", origin, w.Code)
		}
	}

	// Конфиг не должен измениться
	saved, err := config.Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Background != "#000000" {
		t.Errorf("config was modified: background %q", saved.Background)
	}
}

func TestGuard_RejectsSecFetchCrossSite(t *testing.T) {
	h := newGuardedHandler(t, saveTestConfig(t, &config.Config{}), true)

	body, _ := json.Marshal(config.Config{})
	req := httptest.NewRequest(http.MethodPost, "/api/config", bytes.NewReader(body))
	req.Host = "localhost:1221"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Errorf("got %d, want 403", w.Code)
	}
}

func TestGuard_AllowsSameOriginPost(t *testing.T) {
	h := newGuardedHandler(t, saveTestConfig(t, &config.Config{}), true)

	w := postJSON(t, h, "localhost:1221", "http://localhost:1221", config.Config{Background: "#ffffff"})
	if w.Code != http.StatusNoContent {
		t.Errorf("same origin: got %d, want 204", w.Code)
	}
	// Без Origin (curl) — тоже разрешено
	w = postJSON(t, h, "localhost:1221", "", config.Config{Background: "#ffffff"})
	if w.Code != http.StatusNoContent {
		t.Errorf("no origin: got %d, want 204", w.Code)
	}
}

func TestGuard_RejectsCrossOriginUpload(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	h := newGuardedHandler(t, cfgPath, true)

	req := uploadRequest(t, "bg.png", pngHeader)
	req.Host = "localhost:1221"
	req.Header.Set("Origin", "http://evil.example.com")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Errorf("got %d, want 403", w.Code)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(cfgPath), "background.png")); err == nil {
		t.Error("background file was written")
	}
}

// ── POST /api/config: Content-Type и валидация ──────────────────────────────

func TestPostConfig_RequiresJSONContentType(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{}))

	for _, ct := range []string{"", "text/plain", "application/x-www-form-urlencoded"} {
		req := httptest.NewRequest(http.MethodPost, "/api/config", strings.NewReader(`{}`))
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusUnsupportedMediaType {
			t.Errorf("Content-Type %q: got %d, want 415", ct, w.Code)
		}
	}
}

func TestPostConfig_AcceptsJSONWithCharset(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{}))

	req := httptest.NewRequest(http.MethodPost, "/api/config", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Errorf("got %d, want 204", w.Code)
	}
}

func TestPostConfig_RejectsInvalidConfig(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{}))

	bad := config.Config{Groups: []config.Group{{Name: "G", X: 11, W: 3}}}
	body, _ := json.Marshal(bad)
	req := httptest.NewRequest(http.MethodPost, "/api/config", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Errorf("got %d, want 400", w.Code)
	}
}

func TestPostConfig_ConcurrentWritesKeepValidFile(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	mux := newTestMux(t, cfgPath)

	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			cfg := config.Config{Background: fmt.Sprintf("#%06d", i)}
			body, _ := json.Marshal(cfg)
			req := httptest.NewRequest(http.MethodPost, "/api/config", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			mux.ServeHTTP(httptest.NewRecorder(), req)
		}()
	}
	wg.Wait()

	saved, err := config.Load(cfgPath)
	if err != nil {
		t.Fatalf("config corrupted after concurrent writes: %v", err)
	}
	if !strings.HasPrefix(saved.Background, "#") {
		t.Errorf("unexpected background %q", saved.Background)
	}
	// Временные файлы не должны оставаться
	entries, _ := os.ReadDir(filepath.Dir(cfgPath))
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Errorf("leftover temp file: %s", e.Name())
		}
	}
}

// ── Загрузка фона ────────────────────────────────────────────────────────────

func TestUpload_RejectsNonImage(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	mux := newTestMux(t, cfgPath)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, uploadRequest(t, "evil.png", []byte("<html><script>alert(1)</script></html>")))
	if w.Code != http.StatusBadRequest {
		t.Errorf("got %d, want 400", w.Code)
	}
	entries, _ := os.ReadDir(filepath.Dir(cfgPath))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "background") || strings.HasPrefix(e.Name(), ".background") {
			t.Errorf("unexpected file written: %s", e.Name())
		}
	}
}

func TestUpload_UsesSniffedExtension(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	dir := filepath.Dir(cfgPath)
	mux := newTestMux(t, cfgPath)

	// Имя файла с расширением .html, но содержимое — PNG
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, uploadRequest(t, "pic.html", pngHeader))
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200: %s", w.Code, w.Body)
	}
	if _, err := os.Stat(filepath.Join(dir, "background.png")); err != nil {
		t.Errorf("background.png not written: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "background.html")); err == nil {
		t.Error("background.html must not be written")
	}

	var resp map[string]string
	json.NewDecoder(w.Body).Decode(&resp)
	if !strings.HasPrefix(resp["url"], "/bg?v=") {
		t.Errorf("url must be cache-busted, got %q", resp["url"])
	}
}

func TestUpload_ReplacesPreviousBackground(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	dir := filepath.Dir(cfgPath)
	mux := newTestMux(t, cfgPath)

	mux.ServeHTTP(httptest.NewRecorder(), uploadRequest(t, "a.png", pngHeader))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, uploadRequest(t, "b.jpg", jpegHeader))
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
	if _, err := os.Stat(filepath.Join(dir, "background.png")); err == nil {
		t.Error("old background.png must be removed")
	}
	if _, err := os.Stat(filepath.Join(dir, "background.jpg")); err != nil {
		t.Errorf("background.jpg not written: %v", err)
	}
}

func TestUpload_AcceptsAvif(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	mux := newTestMux(t, cfgPath)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, uploadRequest(t, "x.avif", avifHeader))
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200: %s", w.Code, w.Body)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(cfgPath), "background.avif")); err != nil {
		t.Errorf("background.avif not written: %v", err)
	}
}

func TestGetBg_NoCacheHeader(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{})
	mux := newTestMux(t, cfgPath)
	mux.ServeHTTP(httptest.NewRecorder(), uploadRequest(t, "a.png", pngHeader))

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/bg?v=123", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
	if cc := w.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control: got %q, want no-cache", cc)
	}
}

// ── isLoopbackAddr ───────────────────────────────────────────────────────────

func TestIsLoopbackAddr(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:1221": true,
		"localhost:1221": true,
		"[::1]:1221":     true,
		"0.0.0.0:1221":   false,
		":1221":          false,
		"10.0.0.5:1221":  false,
	}
	for addr, want := range cases {
		if got := isLoopbackAddr(addr); got != want {
			t.Errorf("isLoopbackAddr(%q) = %v, want %v", addr, got, want)
		}
	}
}
