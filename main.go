package main

import (
	"context"
	"embed"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"strconv"
	"syscall"

	"github.com/kalx77/local-start-page/config"
	"github.com/kalx77/local-start-page/server"
)

//go:embed web
var webFS embed.FS

// defaultPort — порт по умолчанию, если он не задан ни флагом, ни в конфиге.
const defaultPort = 1221

// defaultConfigPath — путь к конфигу по умолчанию при ручном запуске.
const defaultConfigPath = "./config.toml"

func main() {
	configPath := flag.String("config", defaultConfigPath, "path to config file")
	port := flag.Int("port", 0, "port to listen on (overrides config, default 1221)")
	listen := flag.String("listen", "127.0.0.1", "interface to listen on (use 0.0.0.0 to expose to the network)")
	daemon := flag.Bool("daemon", false, "run server in background")
	stop := flag.Bool("stop", false, "stop background server")
	status := flag.Bool("status", false, "show background server status")
	install := flag.Bool("install", false, "install as system service (launchd/systemd/Task Scheduler)")
	uninstall := flag.Bool("uninstall", false, "remove system service")
	flag.Parse()

	if *port < 0 || *port > 65535 {
		log.Fatalf("invalid port %d: must be 1..65535", *port)
	}

	switch {
	case *stop:
		stopDaemon()
		return
	case *status:
		showStatus()
		return
	case *uninstall:
		uninstallService()
		return
	case *install:
		installService(installOptions{
			Port:       *port,
			Listen:     *listen,
			ConfigPath: *configPath,
			ConfigSet:  flagWasSet("config"),
		})
		return
	}

	if err := config.EnsureExists(*configPath); err != nil {
		log.Fatalf("failed to create default config: %v", err)
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("failed to load config: %v", err)
	}

	effectivePort := resolvePort(*port, cfg.Port)
	if *port != 0 && cfg.Port != *port {
		cfg.Port = *port
		if saveErr := config.Save(*configPath, cfg); saveErr != nil {
			log.Printf("warning: could not save port to config: %v", saveErr)
		}
	}

	if *daemon {
		startDaemon(*configPath, effectivePort, *listen)
		return
	}

	addr := net.JoinHostPort(*listen, strconv.Itoa(effectivePort))
	log.Printf("starting local-start-page on http://%s", addr)
	ctx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	if err := server.Start(ctx, addr, *configPath, webFS); err != nil {
		log.Fatalf("server error: %v", err)
	}
	log.Println("server stopped")
}

// resolvePort выбирает порт по приоритету: флаг, затем конфиг, затем значение по умолчанию.
func resolvePort(flagPort, configPort int) int {
	if flagPort != 0 {
		return flagPort
	}
	if configPort != 0 {
		return configPort
	}
	return defaultPort
}

// flagWasSet сообщает, что флаг был явно передан в командной строке.
func flagWasSet(name string) bool {
	set := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}

// die печатает сообщение об ошибке и завершает процесс с кодом 1.
func die(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "error: "+format+"\n", args...)
	os.Exit(1)
}
