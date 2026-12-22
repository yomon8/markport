package cli

import (
	"bytes"
	"crypto/rand"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	// Helper processes exit via os.Exit, so use a unique nonexistent directory.
	if err := os.Setenv("XDG_CONFIG_HOME", filepath.Join(os.TempDir(), "markport-cli-"+rand.Text())); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}

func TestResolveConfig(t *testing.T) {
	base := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", base)
	t.Chdir(base)
	if err := os.Mkdir("markport", 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join("markport", "config.toml")
	if err := os.WriteFile(path, []byte(`[server]
host="0.0.0.0"
auto_port=true
manage_servers=true
title=" Notes "
[ui]
theme="nord"
wrap_code=false
`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("work.toml", []byte("[server]\nport=4455"), 0600); err != nil {
		t.Fatal(err)
	}
	var warnings bytes.Buffer
	o, err := resolve([]string{"notes"}, &warnings)
	if err != nil || o.Host != "0.0.0.0" || !o.AutoPort || !o.ManageServers || o.Title != "Notes" || o.UI == nil || *o.UI.Theme != "nord" || *o.UI.WrapCode || strings.Count(warnings.String(), "Warning:") != 2 {
		t.Fatalf("%+v %v %s", o, err, &warnings)
	}
	warnings.Reset()
	o, err = resolve([]string{"--host=127.0.0.1", "--port", "3000", "--title=", "--no-manage-servers"}, &warnings)
	if err != nil || o.Host != "127.0.0.1" || o.Port != 3000 || o.AutoPort || o.ManageServers || o.Title != "" || o.UI == nil || warnings.Len() != 0 {
		t.Fatalf("%+v %v %s", o, err, &warnings)
	}
	o, err = resolve([]string{"--config", "work.toml"}, io.Discard)
	if err != nil || o.Port != 4455 || o.AutoPort || o.UI != nil || o.ManageServers || o.Host != "127.0.0.1" {
		t.Fatalf("%+v %v", o, err)
	}
	o, err = resolve([]string{"--config=work.toml", "--auto-port", "--lan"}, io.Discard)
	if err != nil || !o.AutoPort || o.Host != "0.0.0.0" {
		t.Fatalf("%+v %v", o, err)
	}
	if err := os.WriteFile(path, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"--no-config"}, {"--config=work.toml"}, {"--version"}, {"--help"}, {"--list-servers"}, {"--update"}, {"--check-update"}} {
		if _, err := resolve(args, io.Discard); err != nil {
			t.Errorf("%v: %v", args, err)
		}
	}
	for _, args := range [][]string{nil, {"--config"}, {"--config="}, {"--config", "--lan"}, {"--config", "missing"}, {"--no-config", "--config=work.toml"}, {"--config=a", "--config=b"}, {"--no-config", "--no-config"}, {"--manage-servers", "--no-manage-servers"}, {"--version", "--config=a"}, {"--update", "--no-config"}, {"--no-manage-servers", "--list-servers"}} {
		var msg bytes.Buffer
		if code := Run(args, io.Discard, &msg); code != 2 || msg.Len() == 0 {
			t.Errorf("%v: code=%d %s", args, code, &msg)
		}
	}
}
