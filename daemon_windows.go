//go:build windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
)

// createNewProcessGroup и detachedProcess — флаги CreateProcess для фонового запуска без консоли.
const (
	createNewProcessGroup = 0x00000200
	detachedProcess       = 0x00000008
)

// pidFile — путь к файлу с PID фонового процесса.
var pidFile = filepath.Join(os.TempDir(), "local-start-page.pid")

// logFile — путь к логу фонового процесса.
var logFile = filepath.Join(os.TempDir(), "local-start-page.log")

// detachAttr возвращает атрибуты, запускающие процесс без консоли в отдельной группе.
func detachAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		CreationFlags: createNewProcessGroup | detachedProcess,
		HideWindow:    true,
	}
}

// processAlive сообщает, что процесс с указанным PID существует и ещё не завершился.
func processAlive(pid int) bool {
	const processQueryLimitedInformation = 0x1000
	const stillActive = 259
	h, err := syscall.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(h)
	var code uint32
	if err := syscall.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == stillActive
}

// terminateProcess завершает процесс: на Windows нет SIGTERM, поэтому используется Kill.
func terminateProcess(pid int) error {
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Kill()
}
