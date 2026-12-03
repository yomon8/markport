//go:build !windows

package restart

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLocalControlSocketAndDirectoryArePrivate(t *testing.T) {
	listener, cleanup, err := listenLocal()
	if err != nil {
		t.Fatal(err)
	}
	path := listener.Addr().String()
	defer cleanup()
	defer listener.Close()
	for name, mode := range map[string]os.FileMode{path: 0600, filepath.Dir(path): 0700} {
		info, err := os.Stat(name)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != mode {
			t.Fatalf("%s permissions are %o, want %o", name, info.Mode().Perm(), mode)
		}
	}
}
