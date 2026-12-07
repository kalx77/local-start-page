package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kalx77/local-start-page/config"
)

func TestResolvePort(t *testing.T) {
	cases := []struct{ flag, cfg, want int }{
		{0, 0, defaultPort},
		{0, 8080, 8080},
		{9090, 8080, 9090},
		{9090, 0, 9090},
	}
	for _, c := range cases {
		if got := resolvePort(c.flag, c.cfg); got != c.want {
			t.Errorf("resolvePort(%d, %d) = %d, want %d", c.flag, c.cfg, got, c.want)
		}
	}
}

// ── prepareInstalledConfig ───────────────────────────────────────────────────

func TestPrepareInstalledConfig_CreatesDefault(t *testing.T) {
	target := filepath.Join(t.TempDir(), "config.toml")

	port, err := prepareInstalledConfig(target, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if port != defaultPort {
		t.Errorf("port: got %d, want %d", port, defaultPort)
	}
	if _, err := config.Load(target); err != nil {
		t.Errorf("config not created: %v", err)
	}
}

func TestPrepareInstalledConfig_ImportsLocalConfigAndBackground(t *testing.T) {
	srcDir := t.TempDir()
	src := filepath.Join(srcDir, "config.toml")
	if err := config.Save(src, &config.Config{Background: "url(/bg)", Port: 7777,
		Groups: []config.Group{{Name: "Mine"}}}); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(srcDir, "background.png"), []byte("png"), 0644)

	dstDir := t.TempDir()
	target := filepath.Join(dstDir, "config.toml")
	port, err := prepareInstalledConfig(target, src, 0)
	if err != nil {
		t.Fatal(err)
	}
	if port != 7777 {
		t.Errorf("port: got %d, want 7777 from imported config", port)
	}
	cfg, err := config.Load(target)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Groups) != 1 || cfg.Groups[0].Name != "Mine" {
		t.Errorf("groups not imported: %+v", cfg.Groups)
	}
	if _, err := os.Stat(filepath.Join(dstDir, "background.png")); err != nil {
		t.Errorf("background not copied: %v", err)
	}
}

func TestPrepareInstalledConfig_DoesNotOverwriteExisting(t *testing.T) {
	srcDir := t.TempDir()
	src := filepath.Join(srcDir, "config.toml")
	config.Save(src, &config.Config{Groups: []config.Group{{Name: "Local"}}})

	target := filepath.Join(t.TempDir(), "config.toml")
	config.Save(target, &config.Config{Port: 1500, Groups: []config.Group{{Name: "Installed"}}})

	port, err := prepareInstalledConfig(target, src, 0)
	if err != nil {
		t.Fatal(err)
	}
	if port != 1500 {
		t.Errorf("port: got %d, want 1500", port)
	}
	cfg, _ := config.Load(target)
	if cfg.Groups[0].Name != "Installed" {
		t.Errorf("installed config was overwritten: %+v", cfg.Groups)
	}
}

func TestPrepareInstalledConfig_FlagPortSaved(t *testing.T) {
	target := filepath.Join(t.TempDir(), "config.toml")
	config.Save(target, &config.Config{Port: 1500})

	port, err := prepareInstalledConfig(target, "", 8080)
	if err != nil {
		t.Fatal(err)
	}
	if port != 8080 {
		t.Errorf("port: got %d, want 8080", port)
	}
	cfg, _ := config.Load(target)
	if cfg.Port != 8080 {
		t.Errorf("saved port: got %d, want 8080", cfg.Port)
	}
}

// ── Шаблоны сервисов ─────────────────────────────────────────────────────────

func TestPlistTemplate_EscapesXML(t *testing.T) {
	sc := svcConfig{
		BinPath:    "/Users/a&b/bin/local-start-page",
		ConfigPath: "/Users/a&b/Library/Application Support/<x>/config.toml",
		LogPath:    "/tmp/log",
		Listen:     "127.0.0.1",
	}
	out, err := renderTemplate(plistTmpl, sc)
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	if !strings.Contains(s, "/Users/a&amp;b/bin/local-start-page") {
		t.Errorf("ampersand not escaped:\n%s", s)
	}
	if strings.Contains(s, "<x>") {
		t.Errorf("angle brackets not escaped:\n%s", s)
	}
	if strings.Contains(s, "--port") {
		t.Error("port must come from config, not from service args")
	}
}

func TestSystemdTemplate_QuotesPaths(t *testing.T) {
	sc := svcConfig{
		BinPath:    "/home/u/.local/bin/local-start-page",
		ConfigPath: "/home/u/my configs/100%/config.toml",
		LogPath:    "/home/u/.config/local-start-page/server.log",
		Listen:     "127.0.0.1",
	}
	out, err := renderTemplate(systemdTmpl, sc)
	if err != nil {
		t.Fatal(err)
	}
	want := `--config "/home/u/my configs/100%%/config.toml"`
	if !strings.Contains(string(out), want) {
		t.Errorf("ExecStart not quoted/escaped, want %q in:\n%s", want, out)
	}
}

// ── copyFile ─────────────────────────────────────────────────────────────────

func TestCopyFile_ReplacesAtomically(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src")
	dst := filepath.Join(dir, "dst")
	os.WriteFile(src, []byte("new"), 0644)
	os.WriteFile(dst, []byte("old contents"), 0644)

	if err := copyFile(src, dst, 0755); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(dst)
	if string(got) != "new" {
		t.Errorf("dst: got %q, want new", got)
	}
	info, _ := os.Stat(dst)
	if info.Mode().Perm() != 0755 {
		t.Errorf("perm: got %v, want 0755", info.Mode().Perm())
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 2 {
		t.Errorf("leftover temp files: %d entries", len(entries))
	}
}
