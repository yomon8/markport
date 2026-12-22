package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"

	"github.com/markport/markport/internal/config"
	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/update"
)

var Version = "dev"

type Options struct {
	UI                  *config.UI
	Directory           string
	Host                string
	Port                int
	AutoPort            bool
	ManageServers       bool
	Title               string
	Help, ShowVersion   bool
	Update, CheckUpdate bool
	ListServers, JSON   bool
}

type startupFlags struct {
	path                                string
	skip, host, port, title, management bool
}

func Parse(args []string) (Options, error) {
	return parse(args, &startupFlags{})
}

func parse(args []string, flags *startupFlags) (Options, error) {
	o := Options{Directory: ".", Host: "127.0.0.1", Port: 3000}
	seenDir, seenHost, seenPort := false, false, false
	seenTitle := false
	seenLAN := false
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--help" || a == "-h":
			o.Help = true
		case a == "--version":
			o.ShowVersion = true
		case a == "--list-servers":
			if o.ListServers {
				return o, errors.New("--list-servers specified more than once")
			}
			o.ListServers = true
		case a == "--json":
			if o.JSON {
				return o, errors.New("--json specified more than once")
			}
			o.JSON = true
		case a == "--update" || a == "--check-update":
			if o.Update || o.CheckUpdate {
				return o, errors.New("specify only one update flag, once")
			}
			o.Update = a == "--update"
			o.CheckUpdate = a == "--check-update"
		case a == "--lan":
			if seenLAN {
				return o, errors.New("--lan specified more than once")
			}
			seenLAN = true
			o.Host = "0.0.0.0"
		case a == "--auto-port":
			if o.AutoPort {
				return o, errors.New("--auto-port specified more than once")
			}
			o.AutoPort = true
		case a == "--manage-servers" || a == "--no-manage-servers":
			if flags.management {
				return o, errors.New("specify only one server management flag, once")
			}
			flags.management = true
			o.ManageServers = a == "--manage-servers"
		case a == "--no-config" || a == "--config" || strings.HasPrefix(a, "--config="):
			if flags.skip || flags.path != "" {
				return o, errors.New("specify only one of --config or --no-config, once")
			}
			if a == "--no-config" {
				flags.skip = true
				continue
			}
			flags.path = strings.TrimPrefix(a, "--config=")
			if a == "--config" {
				i++
				if i >= len(args) || strings.HasPrefix(args[i], "-") {
					return o, errors.New("--config requires a path")
				}
				flags.path = args[i]
			}
			if strings.TrimSpace(flags.path) == "" {
				return o, errors.New("--config requires a path")
			}
		case a == "--host" || strings.HasPrefix(a, "--host="):
			if seenHost {
				return o, errors.New("--host specified more than once")
			}
			seenHost = true
			value := ""
			if a == "--host" {
				i++
				if i >= len(args) {
					return o, errors.New("--host requires an IPv4 address")
				}
				value = args[i]
			} else {
				value = strings.TrimPrefix(a, "--host=")
			}
			addr, err := netip.ParseAddr(value)
			if err != nil || !addr.Is4() {
				return o, fmt.Errorf("invalid host %q: expected an IPv4 address", value)
			}
			o.Host = addr.String()
		case a == "--port" || strings.HasPrefix(a, "--port="):
			if seenPort {
				return o, errors.New("--port specified more than once")
			}
			seenPort = true
			value := ""
			if a == "--port" {
				i++
				if i >= len(args) {
					return o, errors.New("--port requires a number")
				}
				value = args[i]
			} else {
				value = strings.TrimPrefix(a, "--port=")
			}
			n, err := strconv.Atoi(value)
			if err != nil || n < 1 || n > 65535 {
				return o, fmt.Errorf("invalid port %q: expected 1–65535", value)
			}
			o.Port = n
		case a == "--title" || strings.HasPrefix(a, "--title="):
			if seenTitle {
				return o, errors.New("--title specified more than once")
			}
			seenTitle = true
			value := strings.TrimPrefix(a, "--title=")
			if a == "--title" {
				i++
				if i >= len(args) || strings.HasPrefix(args[i], "--") {
					return o, errors.New("--title requires a title")
				}
				value = args[i]
			}
			o.Title = strings.TrimSpace(value)
		case strings.HasPrefix(a, "-"):
			return o, fmt.Errorf("unknown option %q", a)
		default:
			if seenDir {
				return o, errors.New("only one directory may be specified")
			}
			seenDir = true
			o.Directory = a
		}
	}
	flags.host, flags.port, flags.title = seenLAN || seenHost, seenPort || o.AutoPort, seenTitle
	if !o.Help && (flags.path != "" || flags.skip || flags.management) && (o.ListServers || o.Update || o.CheckUpdate || o.ShowVersion) {
		return o, errors.New("configuration and server management flags are startup options only")
	}
	if seenLAN && seenHost {
		return o, errors.New("--lan and --host cannot be used together")
	}
	if o.AutoPort && seenPort {
		return o, errors.New("--auto-port and --port cannot be used together")
	}
	if !o.Help && o.JSON && !o.ListServers {
		return o, errors.New("--json requires --list-servers")
	}
	if !o.Help && o.ListServers && (seenDir || seenHost || seenLAN || seenPort || o.AutoPort || seenTitle || o.ShowVersion || o.Update || o.CheckUpdate) {
		return o, errors.New("--list-servers must be used without a directory, startup options, update flags, or --version")
	}
	if !o.Help && (o.Update || o.CheckUpdate) && (seenDir || seenHost || seenLAN || seenPort || o.AutoPort || seenTitle || o.ShowVersion) {
		return o, errors.New("update flags must be used without a directory, startup options, or --version")
	}
	return o, nil
}

// Resolve startup settings before choosing a launcher. Workers receive only resolved values.
func resolve(args []string, stderr io.Writer) (Options, error) {
	var flags startupFlags
	o, err := parse(args, &flags)
	if err != nil || flags.skip || o.Help || o.ShowVersion || o.ListServers || o.Update || o.CheckUpdate {
		return o, err
	}
	cfg, path, err := config.Load(flags.path)
	if err != nil {
		return o, err
	}
	s := cfg.Server
	if !flags.host && s.Host != nil {
		o.Host = *s.Host
		if !netip.MustParseAddr(o.Host).IsLoopback() {
			fmt.Fprintf(stderr, "Warning: %q enables network access on %s.\n", path, o.Host)
		}
	}
	if !flags.port {
		o.AutoPort = s.AutoPort
		if s.Port != nil {
			o.Port = *s.Port
		}
	}
	if !flags.title {
		o.Title = s.Title
	}
	if !flags.management && s.ManageServers {
		o.ManageServers = true
		fmt.Fprintf(stderr, "Warning: %q enables server management.\n", path)
	}
	o.UI = cfg.UI
	return o, nil
}

// Main dispatches the private worker role only in the actual executable.
func Main(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 1 && args[0] == workerArgument {
		return runWorker(stdin, stdout, stderr)
	}
	return run(args, stdout, stderr, true)
}

func Run(args []string, stdout, stderr io.Writer) int { return run(args, stdout, stderr, false) }

func run(args []string, stdout, stderr io.Writer, canLaunchWorker bool) int {
	o, err := resolve(args, stderr)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	if o.Help {
		fmt.Fprintln(stdout, `Usage: markport [directory] [--config PATH | --no-config] [--host IPv4 | --lan]
                [--port PORT | --auto-port] [--title TEXT] [--manage-servers | --no-manage-servers]
       markport --help
       markport --version
       markport --list-servers [--json]
       markport --check-update
       markport --update

--config PATH       Load only this TOML file (relative to the working directory).
--no-config         Skip the user configuration file.
--lan               Listen on all IPv4 interfaces (alias for --host 0.0.0.0).
--auto-port         Let the OS assign an available port. Conflicts with --port.
--title TEXT        Set a fixed browser tab title (overridden by browser settings).
--manage-servers    Enable version switching in Server info. LAN access requires the terminal code.
--no-manage-servers Disable configured server management.
--list-servers      List running Markport servers for this OS user on this host.
--json              Output the server list as JSON (requires --list-servers).

Configuration: $XDG_CONFIG_HOME/markport/config.toml (default ~/.config/markport/config.toml)
  [server] host, port, auto_port, manage_servers, title
  [ui]     theme, content_width, wrap_code, wrap_tables
Startup flags override server settings. Saved browser preferences override UI defaults.
Example: markport ./notes --config ./work.toml --port 8080`)
		return 0
	}
	if o.ShowVersion {
		fmt.Fprintln(stdout, Version)
		return 0
	}
	if o.ListServers {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		registry, err := discovery.Default()
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		return listServers(ctx, registry, o.JSON, stdout, stderr)
	}
	if o.Update || o.CheckUpdate {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		updater := update.New(Version)
		var result update.Result
		if o.Update {
			result, err = updater.Update(ctx)
		} else {
			result, err = updater.Check(ctx)
		}
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		fmt.Fprintf(stdout, "Current version: %s\nLatest stable version: %s\n", result.Current, result.Latest)
		switch {
		case result.Updated:
			fmt.Fprintf(stdout, "Updated %s to %s at %s.\nUse Server info on a server started with --manage-servers, or restart running servers manually.\n", result.Current, result.Latest, result.Path)
		case !result.Comparable:
			fmt.Fprintln(stdout, "This development build cannot be compared or updated. Install an official release manually.")
		case result.Available:
			fmt.Fprintln(stdout, "Update available. Run markport --update to install it.")
		default:
			fmt.Fprintln(stdout, "No newer stable version is available.")
		}
		if result.Backup != "" {
			fmt.Fprintf(stdout, "Previous executable retained at %s; remove it after all old Markport processes exit.\n", result.Backup)
		}
		return 0
	}
	workingDirectory, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	// A development build can manage other servers without being a candidate
	// for a version switch itself. Keep ordinary dev launches single-process.
	if canLaunchWorker && (o.ManageServers || update.StableVersion(Version)) {
		return runLauncher(o, workingDirectory, stdout, stderr)
	}
	return runStandalone(o, workingDirectory, stdout, stderr)
}
