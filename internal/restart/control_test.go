package restart

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLocalControlRequiresLocalAddressAndCertificatePin(t *testing.T) {
	var calls atomic.Int32
	endpoint, closeControl, err := Listen(func(_ context.Context, r Request) Reply {
		calls.Add(1)
		return Reply{State: r.Action}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer closeControl()
	r := Request{Action: "status"}
	for _, endpoint := range []Endpoint{
		{Address: "127.0.0.1:1234", Pin: endpoint.Pin},
		{Address: endpoint.Address, Pin: strings.Repeat("0", 64)},
	} {
		if _, err := endpoint.Call(t.Context(), r); err == nil {
			t.Fatal("invalid control endpoint accepted")
		}
	}
	if reply, err := endpoint.Call(t.Context(), r); err != nil || reply.State != r.Action || calls.Load() != 1 {
		t.Fatalf("authenticated call failed: %+v %v, calls=%d", reply, err, calls.Load())
	}
}
