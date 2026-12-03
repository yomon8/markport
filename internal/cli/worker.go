package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"time"

	"github.com/markport/markport/internal/server"
)

// Version the pipe protocol independently of the public release. A launcher
// can outlive several successive workers installed at its original path.
const workerArgument = "--internal-serve-worker-v1"

type workerConfig struct {
	Options Options
	CWD     string
	Control server.RestartControl
}

type workerReply struct {
	ID, Version, Root, Error string
	Port                     int
	Sequence                 int
}

type workerCommand struct {
	Name     string
	Sequence int
}

func runWorker(stdin io.Reader, stdout, stderr io.Writer) int {
	ctx, stop := processContext()
	defer stop()
	decoder, encoder := json.NewDecoder(stdin), json.NewEncoder(stdout)
	var config workerConfig
	if err := decoder.Decode(&config); err != nil {
		return 1
	}
	if !config.Control.Endpoint.Valid() || config.CWD == "" {
		return 1
	}
	s, err := prepareServing(config.Options, config.CWD, &config.Control, stderr)
	if err != nil {
		_ = encoder.Encode(workerReply{Error: err.Error()})
		return 1
	}
	defer s.close()
	send := func(sequence int, message string) bool {
		return encoder.Encode(workerReply{
			ID: s.app.InstanceID(), Version: Version, Root: s.app.Files.Path, Port: s.app.Port, Error: message, Sequence: sequence,
		}) == nil
	}
	if !send(0, "") {
		return 1
	}

	commands := make(chan workerCommand)
	go func() {
		defer close(commands)
		for {
			var command workerCommand
			if decoder.Decode(&command) != nil {
				return
			}
			select {
			case commands <- command:
			case <-ctx.Done():
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return 0
		case command, ok := <-commands:
			if !ok {
				// Closing the launcher's end of the pipe also stops orphaned workers.
				return 0
			}
			var err error
			switch command.Name {
			case "activate":
				err = s.activate()
			case "pause":
				s.pause()
			default:
				return 1
			}
			message := ""
			if err != nil {
				message = err.Error()
			}
			if !send(command.Sequence, message) {
				return 1
			}
		case err := <-s.serveDone:
			fmt.Fprintf(stderr, "Markport HTTP server stopped: %v\n", err)
			return 1
		case err, ok := <-s.watchErrors:
			s.reportWatchError(err, ok)
		}
	}
}

type workerProcess struct {
	cmd      *exec.Cmd
	input    *os.File
	encoder  *json.Encoder
	replies  chan workerReply
	discard  chan struct{}
	done     chan struct{}
	waitErr  error // Read only after done has closed.
	state    workerReply
	sequence int
}

func startWorker(ctx context.Context, path string, config workerConfig, stderr io.Writer) (*workerProcess, error) {
	in, input, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	out, output, err := os.Pipe()
	if err != nil {
		_ = in.Close()
		_ = input.Close()
		return nil, err
	}
	cmd := exec.Command(path, workerArgument)
	cmd.Dir, cmd.Stdin, cmd.Stdout, cmd.Stderr = config.CWD, in, output, stderr
	err = cmd.Start()
	_ = in.Close()
	_ = output.Close()
	if err != nil {
		_ = input.Close()
		_ = out.Close()
		return nil, err
	}
	p := &workerProcess{cmd: cmd, input: input, encoder: json.NewEncoder(input), replies: make(chan workerReply, 1), discard: make(chan struct{}), done: make(chan struct{})}
	go func() {
		d := json.NewDecoder(out)
		defer close(p.done)
		for {
			var reply workerReply
			if d.Decode(&reply) != nil {
				break
			}
			select {
			case p.replies <- reply:
			case <-p.discard:
			}
		}
		_ = out.Close()
		p.waitErr = cmd.Wait()
	}()
	sent := make(chan error, 1)
	go func() { sent <- p.encoder.Encode(config) }()
	select {
	case err = <-sent:
	case <-ctx.Done():
		err = ctx.Err()
	}
	if err == nil {
		p.state, err = p.receive(ctx, 0)
	}
	if err != nil {
		p.stop()
		return nil, err
	}
	return p, nil
}

func (p *workerProcess) receive(ctx context.Context, sequence int) (workerReply, error) {
	for {
		var reply workerReply
		select {
		case reply = <-p.replies:
		case <-p.done:
			// The final reply may have arrived just before the pipe closed.
			select {
			case reply = <-p.replies:
			default:
				return workerReply{}, errors.New("Markport worker exited unexpectedly")
			}
		case <-ctx.Done():
			return workerReply{}, ctx.Err()
		}
		if reply.Sequence == sequence {
			if reply.Error != "" {
				return reply, errors.New(reply.Error)
			}
			if reply.ID == "" {
				return workerReply{}, errors.New("Markport worker exited unexpectedly")
			}
			return reply, nil
		}
	}
}

func (p *workerProcess) command(ctx context.Context, name string) (workerReply, error) {
	if err := ctx.Err(); err != nil {
		return workerReply{}, err
	}
	p.sequence++
	if err := p.encoder.Encode(workerCommand{Name: name, Sequence: p.sequence}); err != nil {
		return workerReply{}, err
	}
	return p.receive(ctx, p.sequence)
}

func (p *workerProcess) stop() {
	close(p.discard)
	_ = p.input.Close()
	timer := time.NewTimer(shutdownTimeout + time.Second)
	defer timer.Stop()
	select {
	case <-p.done:
	case <-timer.C:
		_ = p.cmd.Process.Kill()
		<-p.done
	}
}
