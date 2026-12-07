package config

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/BurntSushi/toml"
)

// GridCols — количество колонок сетки, в которой фронтенд раскладывает группы.
const GridCols = 12

// maxGridRow — верхняя граница номера строки сетки, защищает от мусорных координат.
const maxGridRow = 1000

// Version — текущая версия формата конфигурации; фронтенд ориентируется на неё при миграциях.
const Version = 2

// MinClockSize и MaxClockSize — допустимый масштаб часов в процентах (0 означает 100%).
const (
	MinClockSize = 50
	MaxClockSize = 200
)

// Config — корневая структура файла конфигурации.
// HideClock — устаревшее поле версии 1: фронтенд переносит его в HideTime и HideDate.
type Config struct {
	Version    int     `toml:"version"    json:"version"`
	Background string  `toml:"background" json:"background"`
	SearchURL  string  `toml:"search_url" json:"search_url"`
	HideClock  bool    `toml:"hide_clock,omitempty" json:"hide_clock,omitempty"`
	HideTime   bool    `toml:"hide_time"  json:"hide_time"`
	HideDate   bool    `toml:"hide_date"  json:"hide_date"`
	ClockSize  int     `toml:"clock_size" json:"clock_size"`
	HideSearch bool    `toml:"hide_search" json:"hide_search"`
	Port       int     `toml:"port"       json:"port"`
	Groups     []Group `toml:"group"      json:"groups"`
}

// Виды отображения группы: список (по умолчанию) или плитки с крупными иконками.
const (
	ViewList  = "list"
	ViewTiles = "tiles"
)

// Group — группа ссылок и её положение в сетке.
// X и W — первая колонка и ширина в колонках, Y — порядок укладки «столбиками»; H не используется
// (высота определяется содержимым) и сохраняется только для совместимости со старыми конфигами.
type Group struct {
	Name      string `toml:"name"      json:"name"`
	Color     string `toml:"color"     json:"color"`
	Collapsed bool   `toml:"collapsed" json:"collapsed"`
	View      string `toml:"view"      json:"view"`
	Links     []Link `toml:"link"      json:"links"`
	X         int    `toml:"x"         json:"x"`
	Y         int    `toml:"y"         json:"y"`
	W         int    `toml:"w"         json:"w"`
	H         int    `toml:"h"         json:"h"`
}

// Link — одна ссылка внутри группы.
type Link struct {
	Name string `toml:"name" json:"name"`
	URL  string `toml:"url"  json:"url"`
	Icon string `toml:"icon" json:"icon"`
}

const defaultConfig = `version = 2
background = "url(/background-default.png)"
search_url = "https://www.google.com/search?q=%s"
port = 1221

[[group]]
name = "Dev"

  [[group.link]]
  name = "GitHub"
  url = "https://github.com"
  icon = ""

  [[group.link]]
  name = "Go Docs"
  url = "https://pkg.go.dev"
  icon = "📖"
`

// EnsureExists создаёт файл конфигурации со значениями по умолчанию, если его ещё нет.
func EnsureExists(path string) error {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return os.WriteFile(path, []byte(defaultConfig), 0644)
	}
	return nil
}

// Load читает и разбирает файл конфигурации.
func Load(path string) (*Config, error) {
	var cfg Config
	if _, err := toml.DecodeFile(path, &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// Parse разбирает конфигурацию из уже прочитанного содержимого файла.
func Parse(data []byte) (*Config, error) {
	var cfg Config
	if _, err := toml.Decode(string(data), &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// Save атомарно записывает конфигурацию: сначала во временный файл в той же директории,
// затем переименовывает его поверх целевого. При сбое старый файл остаётся нетронутым.
func Save(path string, cfg *Config) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() {
		tmp.Close()
		os.Remove(tmpName)
	}
	if err := toml.NewEncoder(tmp).Encode(cfg); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, 0644); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

// Validate проверяет, что значения конфигурации лежат в допустимых пределах.
func (c *Config) Validate() error {
	if c.Version < 0 || c.Version > Version {
		return fmt.Errorf("unsupported config version %d (max %d)", c.Version, Version)
	}
	if c.ClockSize != 0 && (c.ClockSize < MinClockSize || c.ClockSize > MaxClockSize) {
		return fmt.Errorf("clock_size %d out of range %d..%d", c.ClockSize, MinClockSize, MaxClockSize)
	}
	if c.Port < 0 || c.Port > 65535 {
		return fmt.Errorf("port %d out of range 0..65535", c.Port)
	}
	for i, g := range c.Groups {
		if g.X < 0 || g.Y < 0 || g.W < 0 || g.H < 0 {
			return fmt.Errorf("group %d (%q): negative position or size", i, g.Name)
		}
		if g.X+max(g.W, 1) > GridCols {
			return fmt.Errorf("group %d (%q): x+w exceeds %d columns", i, g.Name, GridCols)
		}
		if g.View != "" && g.View != ViewList && g.View != ViewTiles {
			return fmt.Errorf("group %d (%q): unknown view %q", i, g.Name, g.View)
		}
		if g.Y+max(g.H, 1) > maxGridRow {
			return fmt.Errorf("group %d (%q): y+h exceeds %d rows", i, g.Name, maxGridRow)
		}
	}
	return nil
}
