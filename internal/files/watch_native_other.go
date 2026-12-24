//go:build !windows

package files

import (
	"errors"
	"fmt"
	"runtime"
	"syscall"

	"github.com/fsnotify/fsnotify"
)

func newNativeWatcher(_ string) (*nativeWatcher, error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		if runtime.GOOS == "linux" && errors.Is(err, syscall.EMFILE) {
			return nil, fmt.Errorf("%w (%w)", err, ErrInotifyLimit)
		}
		return nil, err
	}
	return &nativeWatcher{watchBackend: w, Events: w.Events, Errors: w.Errors}, nil
}
