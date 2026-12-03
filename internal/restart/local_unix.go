//go:build !windows

package restart

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
)

const socketPrefix = "markport-"
const socketName = "control"

func validAddress(address string) bool {
	return filepath.IsAbs(address) && filepath.Base(address) == socketName &&
		strings.HasPrefix(filepath.Base(filepath.Dir(address)), socketPrefix)
}

func dialLocal(ctx context.Context, address string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "unix", address)
}

func listenLocal() (net.Listener, func(), error) {
	dir, err := os.MkdirTemp("", socketPrefix) // 0700 even when the cache is browsable.
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() { _ = os.Remove(dir) }
	path, err := filepath.Abs(filepath.Join(dir, socketName))
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	if err := os.Chmod(path, 0600); err != nil {
		_ = listener.Close()
		cleanup()
		return nil, nil, err
	}
	return listener, cleanup, nil
}
