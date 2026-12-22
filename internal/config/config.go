// Package config loads the user's startup settings.
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

type File struct {
	Server Server `toml:"server"`
	UI     *UI    `toml:"ui"`
}

type Server struct {
	Host          *string `toml:"host"`
	Port          *int    `toml:"port"`
	AutoPort      bool    `toml:"auto_port"`
	ManageServers bool    `toml:"manage_servers"`
	Title         string  `toml:"title"`
}

type UI struct {
	Theme        *string `toml:"theme" json:"theme,omitempty"`
	ContentWidth *string `toml:"content_width" json:"contentWidth,omitempty"`
	WrapCode     *bool   `toml:"wrap_code" json:"wrapCode,omitempty"`
	WrapTables   *bool   `toml:"wrap_tables" json:"wrapTables,omitempty"`
}

// Load reads exactly one file. An empty path selects the optional user file.
func Load(path string) (File, string, error) {
	automatic := path == ""
	if automatic {
		base := os.Getenv("XDG_CONFIG_HOME")
		if !filepath.IsAbs(base) {
			home, err := os.UserHomeDir()
			if err != nil || !filepath.IsAbs(home) {
				return File{}, "", nil
			}
			base = filepath.Join(home, ".config")
		}
		path = filepath.Join(base, "markport", "config.toml")
	}
	f, err := os.Open(path)
	if automatic && errors.Is(err, fs.ErrNotExist) {
		return File{}, "", nil
	}
	if err != nil {
		return File{}, path, err
	}
	defer f.Close()
	var cfg File
	if err := toml.NewDecoder(f).DisallowUnknownFields().Decode(&cfg); err != nil {
		var strict *toml.StrictMissingError
		if errors.As(err, &strict) {
			return File{}, path, fmt.Errorf("%s: %s", path, strict.String())
		}
		return File{}, path, fmt.Errorf("%s: %w", path, err)
	}
	if err := cfg.validate(); err != nil {
		return File{}, path, fmt.Errorf("%s: %w", path, err)
	}
	cfg.Server.Title = strings.TrimSpace(cfg.Server.Title)
	return cfg, path, nil
}

func (c File) validate() error {
	s := c.Server
	if s.Host != nil {
		if addr, err := netip.ParseAddr(*s.Host); err != nil || !addr.Is4() {
			return errors.New("server.host must be an IPv4 address")
		}
	}
	if s.Port != nil {
		if *s.Port < 1 || *s.Port > 65535 {
			return errors.New("server.port must be 1–65535")
		}
		if s.AutoPort {
			return errors.New("server.port conflicts with server.auto_port = true")
		}
	}
	if c.UI == nil {
		return nil
	}
	if w := c.UI.ContentWidth; w != nil && *w != "standard" && *w != "wide" && *w != "full" {
		return errors.New("ui.content_width must be standard, wide or full")
	}
	if theme := c.UI.Theme; theme != nil {
		switch *theme {
		case "auto", "light", "dark", "sepia", "nord", "catppuccin-mocha", "solarized-light", "rose-pine-dawn", "tokyo-night", "tokyo-night-light", "github-light", "github-dark-dimmed":
		default:
			return fmt.Errorf("unknown ui.theme %q", *theme)
		}
	}
	return nil
}
