package restart

import (
	"context"
	"net"
	"strings"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

const pipePrefix = `\\.\pipe\markport-`

func validAddress(address string) bool {
	suffix, ok := strings.CutPrefix(address, pipePrefix)
	return ok && ValidID(suffix)
}

func dialLocal(ctx context.Context, address string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, address)
}

func listenLocal() (net.Listener, func(), error) {
	token := windows.GetCurrentProcessToken()
	user, err := token.GetTokenUser()
	if err != nil {
		return nil, nil, err
	}
	descriptor := "D:P(A;;GA;;;" + user.User.Sid.String() + ")"
	if token.IsElevated() {
		// The same user SID can belong to a non-elevated process.
		descriptor += "S:(ML;;NW;;;HI)"
	}
	listener, err := winio.ListenPipe(pipePrefix+RandomID(16), &winio.PipeConfig{
		SecurityDescriptor: descriptor,
	})
	return listener, func() {}, err
}
