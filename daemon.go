package main

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// startDaemon перезапускает текущий бинарь в фоне с явно переданными параметрами
// и записывает его PID. Повторный запуск при живом процессе отклоняется.
func startDaemon(configPath string, port int, listen string) {
	if pid, ok := runningPID(); ok {
		fmt.Printf("local-start-page is already running (PID %d)\n", pid)
		os.Exit(1)
	}

	exe, err := os.Executable()
	if err != nil {
		log.Fatalf("cannot find executable: %v", err)
	}
	absConfig, err := filepath.Abs(configPath)
	if err != nil {
		log.Fatalf("cannot resolve config path: %v", err)
	}
	args := []string{"--config", absConfig, "--port", strconv.Itoa(port), "--listen", listen}

	lf, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		log.Fatalf("cannot open log file: %v", err)
	}
	defer lf.Close()

	cmd := exec.Command(exe, args...)
	cmd.Stdout = lf
	cmd.Stderr = lf
	cmd.Stdin = nil
	cmd.SysProcAttr = detachAttr()

	if err := cmd.Start(); err != nil {
		log.Fatalf("failed to start daemon: %v", err)
	}

	if err := os.WriteFile(pidFile, []byte(strconv.Itoa(cmd.Process.Pid)), 0644); err != nil {
		log.Printf("warning: could not write pid file: %v", err)
	}

	fmt.Printf("local-start-page started (PID %d)\n", cmd.Process.Pid)
	fmt.Printf("  URL:  http://localhost:%d\n", port)
	fmt.Printf("  Log:  %s\n", logFile)
	fmt.Printf("  Stop: %s --stop\n", exe)
}

// stopDaemon завершает фоновый процесс, PID которого записан в pid-файле.
func stopDaemon() {
	pid, ok := runningPID()
	if !ok {
		fmt.Println("no running daemon found")
		return
	}
	if err := terminateProcess(pid); err != nil {
		fmt.Printf("failed to stop daemon (PID %d): %v\n", pid, err)
		return
	}
	os.Remove(pidFile)
	fmt.Printf("stopped local-start-page (PID %d)\n", pid)
}

// showStatus печатает, запущен ли фоновый процесс.
func showStatus() {
	pid, ok := runningPID()
	if !ok {
		fmt.Println("status: not running")
		return
	}
	fmt.Printf("status: running (PID %d)\n", pid)
	fmt.Printf("  log: %s\n", logFile)
}

// runningPID читает pid-файл и проверяет, что процесс жив.
// Устаревший pid-файл удаляется.
func runningPID() (int, bool) {
	data, err := os.ReadFile(pidFile)
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 0 {
		os.Remove(pidFile)
		return 0, false
	}
	if !processAlive(pid) {
		os.Remove(pidFile)
		return 0, false
	}
	return pid, true
}
