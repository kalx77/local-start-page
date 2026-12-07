package main

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"text/template"

	"github.com/kalx77/local-start-page/config"
)

// installOptions — параметры командной строки, влияющие на установку сервиса.
type installOptions struct {
	Port       int
	Listen     string
	ConfigPath string
	ConfigSet  bool
}

// svcConfig — вычисленные пути и параметры устанавливаемого сервиса.
type svcConfig struct {
	BinPath    string
	ConfigPath string
	LogPath    string
	Port       int
	Listen     string
}

// backgroundExts — расширения файла фона, который копируется вместе с конфигом.
var backgroundExts = []string{".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"}

// installService копирует бинарь, готовит конфиг и регистрирует сервис автозапуска.
// Если сервис уже установлен, он останавливается и обновляется на месте.
func installService(opts installOptions) {
	sc, err := buildServiceConfig(opts)
	if err != nil {
		die("cannot prepare service config: %v", err)
	}

	updating := isServiceInstalled()
	if updating {
		fmt.Println("Existing installation found — stopping service before update...")
		stopServiceForUpdate()
	}

	for _, dir := range []string{filepath.Dir(sc.BinPath), filepath.Dir(sc.ConfigPath), filepath.Dir(sc.LogPath)} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			die("cannot create directory %s: %v", dir, err)
		}
	}

	importFrom := ""
	if !opts.ConfigSet {
		importFrom = defaultConfigPath
	}
	port, err := prepareInstalledConfig(sc.ConfigPath, importFrom, opts.Port)
	if err != nil {
		die("cannot prepare config: %v", err)
	}
	sc.Port = port

	if err := copyExe(sc.BinPath); err != nil {
		die("cannot install binary: %v", err)
	}

	switch runtime.GOOS {
	case "darwin":
		installMacOS(sc, updating)
	case "linux":
		installLinux(sc, updating)
	case "windows":
		installWindows(sc, updating)
	default:
		die("unsupported OS: %s", runtime.GOOS)
	}
}

// uninstallService останавливает и удаляет сервис автозапуска. Бинарь и конфиг остаются.
func uninstallService() {
	switch runtime.GOOS {
	case "darwin":
		uninstallMacOS()
	case "linux":
		uninstallLinux()
	case "windows":
		uninstallWindows()
	default:
		die("unsupported OS: %s", runtime.GOOS)
	}
}

// isServiceInstalled сообщает, что сервис уже был установлен ранее.
func isServiceInstalled() bool {
	switch runtime.GOOS {
	case "darwin":
		_, err := os.Stat(plistPath())
		return err == nil
	case "linux":
		_, err := os.Stat(systemdUnitPath())
		return err == nil
	case "windows":
		return exec.Command("schtasks", "/query", "/tn", taskName).Run() == nil
	}
	return false
}

// stopServiceForUpdate останавливает работающий сервис, чтобы можно было заменить бинарь.
func stopServiceForUpdate() {
	switch runtime.GOOS {
	case "darwin":
		exec.Command("launchctl", "unload", "-w", plistPath()).Run() //nolint:errcheck
	case "linux":
		exec.Command("systemctl", "--user", "stop", unitName).Run() //nolint:errcheck
	case "windows":
		exec.Command("schtasks", "/end", "/tn", taskName).Run() //nolint:errcheck
	}
}

// buildServiceConfig вычисляет пути бинаря, конфига и лога для текущей ОС.
// Явно переданный --config используется как есть (в абсолютном виде).
func buildServiceConfig(opts installOptions) (svcConfig, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return svcConfig{}, err
	}

	var binPath, cfgDir, logDir string
	switch runtime.GOOS {
	case "darwin":
		binPath = filepath.Join(home, ".local", "bin", "local-start-page")
		cfgDir = filepath.Join(home, "Library", "Application Support", "local-start-page")
		logDir = filepath.Join(home, "Library", "Logs", "local-start-page")
	case "windows":
		binPath = filepath.Join(os.Getenv("LOCALAPPDATA"), "local-start-page", "local-start-page.exe")
		cfgDir = filepath.Join(os.Getenv("APPDATA"), "local-start-page")
		logDir = cfgDir
	default:
		binPath = filepath.Join(home, ".local", "bin", "local-start-page")
		cfgDir = filepath.Join(home, ".config", "local-start-page")
		logDir = cfgDir
	}

	configPath := filepath.Join(cfgDir, "config.toml")
	if opts.ConfigSet {
		configPath, err = filepath.Abs(opts.ConfigPath)
		if err != nil {
			return svcConfig{}, err
		}
	}

	return svcConfig{
		BinPath:    binPath,
		ConfigPath: configPath,
		LogPath:    filepath.Join(logDir, "server.log"),
		Listen:     opts.Listen,
	}, nil
}

// prepareInstalledConfig гарантирует наличие конфига по пути target и возвращает итоговый порт.
// Если target ещё нет, а importFrom существует, конфиг и файл фона копируются оттуда.
// Порт из флага (если задан) записывается в конфиг, иначе берётся из конфига или по умолчанию.
func prepareInstalledConfig(target, importFrom string, flagPort int) (int, error) {
	if _, err := os.Stat(target); os.IsNotExist(err) && importFrom != "" {
		if _, err := os.Stat(importFrom); err == nil {
			if err := copyFile(importFrom, target, 0644); err != nil {
				return 0, err
			}
			if err := copyBackground(filepath.Dir(importFrom), filepath.Dir(target)); err != nil {
				return 0, err
			}
			fmt.Printf("Imported %s into %s\n", importFrom, target)
		}
	}
	if err := config.EnsureExists(target); err != nil {
		return 0, err
	}
	cfg, err := config.Load(target)
	if err != nil {
		return 0, err
	}
	port := resolvePort(flagPort, cfg.Port)
	if cfg.Port != port {
		cfg.Port = port
		if err := config.Save(target, cfg); err != nil {
			return 0, err
		}
	}
	return port, nil
}

// copyBackground копирует первый найденный файл фона из srcDir в dstDir.
func copyBackground(srcDir, dstDir string) error {
	for _, ext := range backgroundExts {
		src := filepath.Join(srcDir, "background"+ext)
		if _, err := os.Stat(src); err == nil {
			return copyFile(src, filepath.Join(dstDir, "background"+ext), 0644)
		}
	}
	return nil
}

// copyExe атомарно копирует текущий исполняемый файл в dst через временный файл и rename.
func copyExe(dst string) error {
	src, err := os.Executable()
	if err != nil {
		return err
	}
	src, err = filepath.EvalSymlinks(src)
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(dst); err == nil && resolved == src {
		return nil
	}
	return copyFile(src, dst, 0755)
}

// copyFile копирует файл во временный файл рядом с dst и затем переименовывает его.
func copyFile(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp, err := os.CreateTemp(filepath.Dir(dst), "."+filepath.Base(dst)+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, perm); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, dst); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

// plistLabel — идентификатор LaunchAgent в launchd.
const plistLabel = "com.local-start-page"

const plistTmpl = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.local-start-page</string>
  <key>ProgramArguments</key>
  <array>
    <string>{{xml .BinPath}}</string>
    <string>--config</string>
    <string>{{xml .ConfigPath}}</string>
    <string>--listen</string>
    <string>{{xml .Listen}}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{{xml .LogPath}}</string>
  <key>StandardErrorPath</key>
  <string>{{xml .LogPath}}</string>
</dict>
</plist>
`

// plistPath возвращает путь к plist-файлу LaunchAgent.
func plistPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "LaunchAgents", plistLabel+".plist")
}

func installMacOS(sc svcConfig, updating bool) {
	p := plistPath()
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		die("cannot create LaunchAgents dir: %v", err)
	}
	if err := writeTemplate(p, plistTmpl, sc); err != nil {
		die("cannot write plist: %v", err)
	}
	exec.Command("launchctl", "unload", "-w", p).Run() //nolint:errcheck
	if out, err := exec.Command("launchctl", "load", "-w", p).CombinedOutput(); err != nil {
		die("launchctl load failed: %v\n%s", err, out)
	}
	if updating {
		printUpdateSummary("launchd", sc)
		return
	}
	printInstallSummary("launchd LaunchAgent", p, sc)
	fmt.Println("  Autostart : on login")
	fmt.Printf("  Logs      : %s\n", sc.LogPath)
	fmt.Println("  Uninstall : local-start-page --uninstall")
}

func uninstallMacOS() {
	p := plistPath()
	exec.Command("launchctl", "unload", "-w", p).Run() //nolint:errcheck
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		fmt.Printf("warning: could not remove plist: %v\n", err)
	}
	fmt.Println("Service removed (launchd).")
}

// unitName — имя пользовательского systemd-юнита.
const unitName = "local-start-page.service"

const systemdTmpl = `[Unit]
Description=Local Start Page
After=network.target

[Service]
ExecStart="{{sdq .BinPath}}" --config "{{sdq .ConfigPath}}" --listen "{{sdq .Listen}}"
Restart=on-failure
RestartSec=5
StandardOutput=append:{{sd .LogPath}}
StandardError=append:{{sd .LogPath}}

[Install]
WantedBy=default.target
`

// systemdUnitPath возвращает путь к пользовательскому systemd-юниту.
func systemdUnitPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "systemd", "user", unitName)
}

func installLinux(sc svcConfig, updating bool) {
	p := systemdUnitPath()
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		die("cannot create systemd user dir: %v", err)
	}
	if err := writeTemplate(p, systemdTmpl, sc); err != nil {
		die("cannot write unit file: %v", err)
	}
	runCmd("systemctl", "--user", "daemon-reload")
	if updating {
		runCmd("systemctl", "--user", "restart", unitName)
		printUpdateSummary("systemd", sc)
		fmt.Printf("  Logs   : %s\n", sc.LogPath)
		return
	}
	runCmd("systemctl", "--user", "enable", "--now", unitName)
	printInstallSummary("systemd user service", p, sc)
	fmt.Println("  Autostart : on login (loginctl enable-linger for headless)")
	fmt.Printf("  Logs      : %s\n", sc.LogPath)
	fmt.Println("  Uninstall : local-start-page --uninstall")
}

func uninstallLinux() {
	exec.Command("systemctl", "--user", "disable", "--now", unitName).Run() //nolint:errcheck
	if err := os.Remove(systemdUnitPath()); err != nil && !os.IsNotExist(err) {
		fmt.Printf("warning: could not remove unit file: %v\n", err)
	}
	exec.Command("systemctl", "--user", "daemon-reload").Run() //nolint:errcheck
	fmt.Println("Service removed (systemd user).")
}

// taskName — имя задачи в планировщике заданий Windows.
const taskName = "local-start-page"

func installWindows(sc svcConfig, updating bool) {
	tr := fmt.Sprintf(`"%s" --config "%s" --listen %s`, sc.BinPath, sc.ConfigPath, sc.Listen)
	out, err := exec.Command(
		"schtasks", "/create",
		"/tn", taskName,
		"/tr", tr,
		"/sc", "ONLOGON",
		"/rl", "LIMITED",
		"/f",
	).CombinedOutput()
	if err != nil {
		die("schtasks /create failed: %v\n%s", err, out)
	}
	exec.Command("schtasks", "/run", "/tn", taskName).Run() //nolint:errcheck
	if updating {
		printUpdateSummary("Task Scheduler", sc)
		return
	}
	printInstallSummary("Task Scheduler", taskName, sc)
	fmt.Println("  Autostart : on login")
	fmt.Printf("  Logs      : %s\n", sc.LogPath)
	fmt.Println("  Uninstall : local-start-page.exe --uninstall")
}

func uninstallWindows() {
	exec.Command("schtasks", "/end", "/tn", taskName).Run()          //nolint:errcheck
	exec.Command("schtasks", "/delete", "/tn", taskName, "/f").Run() //nolint:errcheck
	fmt.Println("Service removed (Task Scheduler).")
}

// templateFuncs — функции экранирования для шаблонов сервисов.
var templateFuncs = template.FuncMap{
	"xml": xmlEscape,
	"sd":  systemdEscape,
	"sdq": systemdQuote,
}

// xmlEscape экранирует строку для вставки в XML (plist).
func xmlEscape(s string) string {
	var b bytes.Buffer
	xml.EscapeText(&b, []byte(s)) //nolint:errcheck
	return b.String()
}

// systemdEscape экранирует спецификаторы systemd (символ %).
func systemdEscape(s string) string {
	return strings.ReplaceAll(s, "%", "%%")
}

// systemdQuote экранирует строку для вставки внутрь двойных кавычек в ExecStart.
func systemdQuote(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return systemdEscape(s)
}

// writeTemplate рендерит шаблон с данными data и записывает результат в path.
func writeTemplate(path, tmpl string, data any) error {
	out, err := renderTemplate(tmpl, data)
	if err != nil {
		return err
	}
	return os.WriteFile(path, out, 0644)
}

// renderTemplate рендерит шаблон сервиса с функциями экранирования.
func renderTemplate(tmpl string, data any) ([]byte, error) {
	t, err := template.New("").Funcs(templateFuncs).Parse(tmpl)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, data); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// runCmd выполняет команду и печатает предупреждение, если она завершилась с ошибкой.
func runCmd(name string, args ...string) {
	if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
		fmt.Printf("warning: %s %v: %v\n%s\n", name, args, err, out)
	}
}

// printInstallSummary печатает итог первичной установки.
func printInstallSummary(method, serviceFile string, sc svcConfig) {
	fmt.Printf("Installed via %s\n", method)
	fmt.Printf("  Binary    : %s\n", sc.BinPath)
	fmt.Printf("  Config    : %s\n", sc.ConfigPath)
	fmt.Printf("  Service   : %s\n", serviceFile)
	fmt.Printf("  URL       : http://localhost:%d\n", sc.Port)
}

// printUpdateSummary печатает итог обновления существующей установки.
func printUpdateSummary(method string, sc svcConfig) {
	fmt.Printf("Updated and restarted (%s)\n", method)
	fmt.Printf("  Binary : %s\n", sc.BinPath)
	fmt.Printf("  Config : %s\n", sc.ConfigPath)
	fmt.Printf("  URL    : http://localhost:%d\n", sc.Port)
}
