package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kalx77/local-start-page/config"
)

func getETag(t *testing.T, mux http.Handler) string {
	t.Helper()
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	etag := w.Header().Get("ETag")
	if etag == "" {
		t.Fatal("GET /api/config must return ETag")
	}
	return etag
}

func postWithETag(t *testing.T, mux http.Handler, etag string, cfg config.Config) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(cfg)
	req := httptest.NewRequest(http.MethodPost, "/api/config", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	return w
}

func TestETag_MatchingSaveReturnsNewETag(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{Background: "#000000"}))

	etag := getETag(t, mux)
	w := postWithETag(t, mux, etag, config.Config{Background: "#111111"})
	if w.Code != http.StatusNoContent {
		t.Fatalf("got %d, want 204: %s", w.Code, w.Body)
	}
	newETag := w.Header().Get("ETag")
	if newETag == "" || newETag == etag {
		t.Errorf("POST must return a new ETag, got %q (old %q)", newETag, etag)
	}
	if got := getETag(t, mux); got != newETag {
		t.Errorf("GET after POST: ETag %q, want %q", got, newETag)
	}
}

func TestETag_StaleSaveRejected(t *testing.T) {
	cfgPath := saveTestConfig(t, &config.Config{Background: "#000000"})
	mux := newTestMux(t, cfgPath)

	// Две вкладки получили одну и ту же версию
	etag := getETag(t, mux)
	if w := postWithETag(t, mux, etag, config.Config{Background: "#aaaaaa"}); w.Code != http.StatusNoContent {
		t.Fatalf("first save: got %d", w.Code)
	}
	w := postWithETag(t, mux, etag, config.Config{Background: "#bbbbbb"})
	if w.Code != http.StatusPreconditionFailed {
		t.Fatalf("stale save: got %d, want 412", w.Code)
	}
	saved, _ := config.Load(cfgPath)
	if saved.Background != "#aaaaaa" {
		t.Errorf("stale save overwrote config: %q", saved.Background)
	}
}

func TestETag_SaveWithoutIfMatchAllowed(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{}))
	if w := postWithETag(t, mux, "", config.Config{Background: "#cccccc"}); w.Code != http.StatusNoContent {
		t.Errorf("got %d, want 204", w.Code)
	}
}

func TestETag_HeadReturnsETag(t *testing.T) {
	mux := newTestMux(t, saveTestConfig(t, &config.Config{}))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodHead, "/api/config", nil))
	if w.Code != http.StatusOK || w.Header().Get("ETag") == "" {
		t.Errorf("HEAD: got %d, ETag %q", w.Code, w.Header().Get("ETag"))
	}
}
