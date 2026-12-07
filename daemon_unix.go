//go:build !windows

package main

import (
	"os"
	"syscall"
)

// pidFile — путь к файлу с PID фонового процесса.
const pidFile = "/tmp/local-start-page.pid"

// logFile — путь к логу фонового процесса.
const logFile = "/tmp/local-start-page.log"

// detachAttr возвращает атрибуты, отвязывающие дочерний процесс от терминала.
func detachAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setsid: true}
}

// processAlive сообщает, что процесс с указанным PID существует.
func processAlive(pid int) bool {
	proc, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	return proc.Signal(syscall.Signal(0)) == nil
}

// terminateProcess посылает процессу SIGTERM для корректной остановки.
func terminateProcess(pid int) error {
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Signal(syscall.SIGTERM)
}
