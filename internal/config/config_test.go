package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHomeFallback(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", "relative")
	t.Chdir(home)
	if err := os.WriteFile("config.toml", []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if cfg, _, err := Load(""); err != nil || cfg != (File{}) {
		t.Fatalf("%+v %v", cfg, err)
	}
	dir := filepath.Join(home, ".config", "markport")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte("[ui]\nwrap_tables=true"), 0600); err != nil {
		t.Fatal(err)
	}
	if cfg, p, err := Load(""); err != nil || p != path || cfg.UI == nil || !*cfg.UI.WrapTables {
		t.Fatalf("%+v %s %v", cfg, p, err)
	}
}

func TestInvalidConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bad.toml")
	for _, body := range []string{"[", "unknown=true", "server.other=1", "server.host='localhost'", "server.port=0", "server.port=65536", "server.port=10\nserver.auto_port=true", "ui.theme='invalid'", "ui.content_width='large'", "ui.wrap_code=1", "server.manage_servers='false'"} {
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := Load(path); err == nil || !strings.Contains(err.Error(), path) {
			t.Errorf("%s: %v", body, err)
		}
	}
}

func TestExampleConfig(t *testing.T) {
	cfg, _, err := Load(filepath.Join("..", "..", "config.example.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.UI == nil || *cfg.UI.Theme != "auto" || *cfg.UI.ContentWidth != "full" || *cfg.UI.WrapCode || *cfg.UI.WrapTables {
		t.Fatalf("unexpected UI defaults: %+v", cfg.UI)
	}
	if *cfg.Server.Host != "127.0.0.1" || *cfg.Server.Port != 3000 || cfg.Server.ManageServers || cfg.Server.AutoPort || cfg.Server.Title != "" {
		t.Fatalf("unexpected server defaults: %+v", cfg.Server)
	}
}
