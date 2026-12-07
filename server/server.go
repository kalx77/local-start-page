package server

import (
	"context"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"time"
)

// shutdownTimeout — сколько ждать завершения активных запросов при остановке сервера.
const shutdownTimeout = 5 * time.Second

// Start запускает HTTP-сервер на addr и блокируется до отмены ctx или ошибки.
// При отмене ctx сервер корректно завершает активные запросы.
func Start(ctx context.Context, addr, configPath string, webFS fs.FS) error {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           NewHandler(configPath, sub, isLoopbackAddr(addr)),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			return err
		}
		if err := <-errCh; err != nil && !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

// NewHandler собирает обработчики приложения и оборачивает их защитным middleware.
// Если loopbackOnly = true, принимаются только запросы с Host, указывающим на localhost.
func NewHandler(configPath string, webFS fs.FS, loopbackOnly bool) http.Handler {
	mux := http.NewServeMux()
	registerHandlers(mux, configPath, webFS)
	return guard(mux, loopbackOnly)
}

// isLoopbackAddr сообщает, что адрес прослушивания привязан к loopback-интерфейсу.
func isLoopbackAddr(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
