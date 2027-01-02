package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// R79 P11 — SOCKS5 upstream proxy + custom DNS servers.
//
// A fake SOCKS5 server (RFC 1928/1929) proves the rule actually carries the traffic: it records the
// CONNECT target, optionally demands username/password, and relays bytes to the real origin. A fake
// UDP DNS server proves a hostname that only the configured resolver knows resolves and connects.

type fakeSocksServer struct {
	ln          net.Listener
	mu          sync.Mutex
	targets     []string
	users       []string
	requireAuth bool
	user, pass  string
	resolve     map[string]string // domain -> host:port the fake "proxy network" can reach
}

func startFakeSocks(t *testing.T, requireAuth bool, user, pass string, resolve map[string]string) *fakeSocksServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSocksServer{ln: ln, requireAuth: requireAuth, user: user, pass: pass, resolve: resolve}
	go func() {
		for {
			c, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go f.serve(c)
		}
	}()
	t.Cleanup(func() { ln.Close() })
	return f
}

func (f *fakeSocksServer) port() int { return f.ln.Addr().(*net.TCPAddr).Port }

func (f *fakeSocksServer) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.targets...)
}

func (f *fakeSocksServer) serve(c net.Conn) {
	defer c.Close()
	head := make([]byte, 2)
	if _, err := io.ReadFull(c, head); err != nil || head[0] != 0x05 {
		return
	}
	methods := make([]byte, int(head[1]))
	if _, err := io.ReadFull(c, methods); err != nil {
		return
	}
	if f.requireAuth {
		if _, err := c.Write([]byte{0x05, 0x02}); err != nil {
			return
		}
		ver := make([]byte, 2)
		if _, err := io.ReadFull(c, ver); err != nil || ver[0] != 0x01 {
			return
		}
		u := make([]byte, int(ver[1]))
		if _, err := io.ReadFull(c, u); err != nil {
			return
		}
		pl := make([]byte, 1)
		if _, err := io.ReadFull(c, pl); err != nil {
			return
		}
		p := make([]byte, int(pl[0]))
		if _, err := io.ReadFull(c, p); err != nil {
			return
		}
		f.mu.Lock()
		f.users = append(f.users, string(u)+":"+string(p))
		f.mu.Unlock()
		if string(u) != f.user || string(p) != f.pass {
			_, _ = c.Write([]byte{0x01, 0x01})
			return
		}
		if _, err := c.Write([]byte{0x01, 0x00}); err != nil {
			return
		}
	} else {
		if _, err := c.Write([]byte{0x05, 0x00}); err != nil {
			return
		}
	}
	req := make([]byte, 4)
	if _, err := io.ReadFull(c, req); err != nil || req[0] != 0x05 || req[1] != 0x01 {
		return
	}
	var target string
	switch req[3] {
	case 0x01:
		ip := make([]byte, 4)
		if _, err := io.ReadFull(c, ip); err != nil {
			return
		}
		target = net.IP(ip).String()
	case 0x04:
		ip := make([]byte, 16)
		if _, err := io.ReadFull(c, ip); err != nil {
			return
		}
		target = net.IP(ip).String()
	case 0x03:
		ln := make([]byte, 1)
		if _, err := io.ReadFull(c, ln); err != nil {
			return
		}
		name := make([]byte, int(ln[0]))
		if _, err := io.ReadFull(c, name); err != nil {
			return
		}
		target = string(name)
	default:
		return
	}
	pb := make([]byte, 2)
	if _, err := io.ReadFull(c, pb); err != nil {
		return
	}
	port := binary.BigEndian.Uint16(pb)
	hostPort := net.JoinHostPort(target, fmt.Sprint(port))
	f.mu.Lock()
	f.targets = append(f.targets, hostPort)
	f.mu.Unlock()

	dialAddr := hostPort
	if mapped, ok := f.resolve[target]; ok {
		dialAddr = mapped
	}
	up, err := net.DialTimeout("tcp", dialAddr, 5*time.Second)
	if err != nil {
		code := byte(0x04) // host unreachable
		if strings.Contains(strings.ToLower(err.Error()), "refused") {
			code = 0x05 // connection refused
		}
		_, _ = c.Write([]byte{0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
		return
	}
	defer up.Close()
	if _, err := c.Write([]byte{0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0}); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(up, c); done <- struct{}{} }()
	go func() { _, _ = io.Copy(c, up); done <- struct{}{} }()
	<-done
}

func socksRule(port int, auth bool) UpstreamProxyRule {
	r := UpstreamProxyRule{ID: 1, Enabled: true, DestinationHost: "*", ProxyHost: "127.0.0.1", ProxyPort: port, Protocol: "socks5", Description: "test socks5"}
	if auth {
		r.Username = "dk"
		r.Password = "s3cret"
	}
	return r
}

// TestSOCKS5UpstreamProxyRoutesTransport — a SOCKS5 rule with destination "*" carries a normal
// engine send: the proxy sees CONNECT origin.test:80 (the hostname, socks5h semantics) and the
// response comes back through the tunnel.
func TestSOCKS5UpstreamProxyRoutesTransport(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "hello through socks5")
	}))
	defer origin.Close()
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "http://"))
	socks := startFakeSocks(t, false, "", "", map[string]string{"origin.test": "127.0.0.1:" + portStr})

	s := defaultSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{socksRule(socks.port(), false)}
	eng, _, _ := testEngine(t, s)
	// use the engine's settings as stored (testEngine starts with the passed settings)
	status, _, body, _, err := eng.doUpstream("http", "origin.test", 80, "GET", "/x", []Header{{Name: "Host", Value: "origin.test"}}, nil, false, true)
	if err != nil {
		t.Fatalf("send through SOCKS5 failed: %v", err)
	}
	if status != 200 || !strings.Contains(string(body), "hello through socks5") {
		t.Fatalf("status=%d body=%q", status, string(body))
	}
	seen := socks.seen()
	if len(seen) == 0 || seen[0] != "origin.test:80" {
		t.Fatalf("SOCKS5 proxy did not see the CONNECT target, got %v", seen)
	}
}

// TestSOCKS5UsernamePasswordAuth — the handshake offers username/password when the rule carries
// credentials and fails loudly when the proxy refuses them.
func TestSOCKS5UsernamePasswordAuth(t *testing.T) {
	socks := startFakeSocks(t, true, "dk", "s3cret", nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	eng, store, _ := newTestEngine(t, t.TempDir())
	defer store.Close()

	conn, err := eng.socks5Connect(ctx, socksRule(socks.port(), true), "127.0.0.1", 1, 5*time.Second)
	if err == nil {
		conn.Close()
		t.Fatalf("connected to a port nothing listens on — expected the CONNECT to be refused through the tunnel")
	} else if !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("expected a refused CONNECT after successful auth, got %v", err)
	}
	if got := socks.users; len(got) == 0 || got[0] != "dk:s3cret" {
		t.Fatalf("proxy did not receive the credentials: %v", got)
	}

	bad := socksRule(socks.port(), true)
	bad.Password = "wrong"
	if _, err := eng.socks5Connect(ctx, bad, "127.0.0.1", 1, 5*time.Second); err == nil || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("wrong password should be rejected, got %v", err)
	}
}

// TestSOCKS5RawDialOrigin — the raw paths (Repeater verbatim, group sends, WebSocket, TLS
// passthrough) dial through dialOrigin, so the same rule covers them.
func TestSOCKS5RawDialOrigin(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	got := make(chan string, 1)
	go func() {
		c, aerr := ln.Accept()
		if aerr != nil {
			return
		}
		defer c.Close()
		br := bufio.NewReader(c)
		line, _ := br.ReadString('\n')
		got <- line
		fmt.Fprint(c, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi")
	}()
	_, portStr, _ := net.SplitHostPort(ln.Addr().String())
	socks := startFakeSocks(t, false, "", "", map[string]string{"raw.test": "127.0.0.1:" + portStr})

	s := defaultSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{socksRule(socks.port(), false)}
	eng, _, _ := testEngine(t, s)
	port := socks.ln.Addr().(*net.TCPAddr).Port // arbitrary; the fake proxy maps the domain
	_ = port
	conn, err := eng.dialOrigin(context.Background(), "raw.test", 19391, 5*time.Second, 0)
	if err != nil {
		t.Fatalf("dialOrigin through SOCKS5 failed: %v", err)
	}
	defer conn.Close()
	fmt.Fprint(conn, "GET /raw HTTP/1.1\r\nHost: raw.test\r\n\r\n")
	buf := make([]byte, 64)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	n, _ := conn.Read(buf)
	if !strings.Contains(string(buf[:n]), "HTTP/1.1 200") {
		t.Fatalf("unexpected response over the tunnel: %q", string(buf[:n]))
	}
	if line := <-got; !strings.Contains(line, "GET /raw") {
		t.Fatalf("origin did not receive the raw request: %q", line)
	}
	if seen := socks.seen(); len(seen) == 0 || seen[0] != "raw.test:19391" {
		t.Fatalf("proxy did not see raw.test:19391, got %v", seen)
	}
}

// TestSOCKS5RuleOnlyMatchesItsDestination — a rule for another host does not capture this traffic.
func TestSOCKS5RuleOnlyMatchesItsDestination(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "direct")
	}))
	defer origin.Close()
	socks := startFakeSocks(t, false, "", "", nil)
	s := defaultSettings()
	r := socksRule(socks.port(), false)
	r.DestinationHost = "only.other.test"
	s.UpstreamProxyRules = []UpstreamProxyRule{r}
	eng, _, _ := testEngine(t, s)
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "http://"))
	var p int
	fmt.Sscanf(portStr, "%d", &p)
	status, _, body, _, err := eng.doUpstream("http", "127.0.0.1", p, "GET", "/x", nil, nil, false, true)
	if err != nil || status != 200 || string(body) != "direct" {
		t.Fatalf("direct send failed: status=%d body=%q err=%v", status, body, err)
	}
	if len(socks.seen()) != 0 {
		t.Fatalf("SOCKS5 proxy should not have been used, saw %v", socks.seen())
	}
}

// fakeDNS answers A queries for one hostname with one IPv4 address (and NOERROR/empty for AAAA).
type fakeDNS struct {
	conn net.PacketConn
	name string
	ip   net.IP
	mu   sync.Mutex
	seen []string
}

func startFakeDNS(t *testing.T, name string, ip net.IP) *fakeDNS {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeDNS{conn: pc, name: name, ip: ip.To4()}
	go func() {
		buf := make([]byte, 512)
		for {
			n, addr, rerr := pc.ReadFrom(buf)
			if rerr != nil {
				return
			}
			if resp := f.answer(buf[:n]); resp != nil {
				_, _ = pc.WriteTo(resp, addr)
			}
		}
	}()
	t.Cleanup(func() { pc.Close() })
	return f
}

func (f *fakeDNS) port() int { return f.conn.LocalAddr().(*net.UDPAddr).Port }

func (f *fakeDNS) answer(q []byte) []byte {
	if len(q) < 12 {
		return nil
	}
	// walk the question name
	i := 12
	var labels []string
	for i < len(q) && q[i] != 0 {
		l := int(q[i])
		if i+1+l > len(q) {
			return nil
		}
		labels = append(labels, string(q[i+1:i+1+l]))
		i += 1 + l
	}
	if i+3 >= len(q) {
		return nil
	}
	qtype := binary.BigEndian.Uint16(q[i+1 : i+3])
	qend := i + 5
	name := strings.ToLower(strings.Join(labels, "."))
	f.mu.Lock()
	f.seen = append(f.seen, fmt.Sprintf("%s/%d", name, qtype))
	f.mu.Unlock()

	resp := make([]byte, 0, qend+16)
	resp = append(resp, q[0], q[1]) // ID
	flags := uint16(0x8180)         // standard response, recursion available, NOERROR
	anCount := uint16(0)
	if name == strings.ToLower(f.name) && qtype == 1 {
		anCount = 1
	}
	resp = append(resp, byte(flags>>8), byte(flags))
	resp = append(resp, 0, 1)                            // QDCOUNT 1
	resp = append(resp, byte(anCount>>8), byte(anCount)) // ANCOUNT
	resp = append(resp, 0, 0, 0, 0)                      // NSCOUNT, ARCOUNT
	resp = append(resp, q[12:qend]...)                   // echo the question
	if anCount == 1 {
		resp = append(resp, 0xC0, 0x0C) // pointer to the question name
		resp = append(resp, 0, 1)       // TYPE A
		resp = append(resp, 0, 1)       // CLASS IN
		resp = append(resp, 0, 0, 0, 60)
		resp = append(resp, 0, 4)
		resp = append(resp, f.ip[0], f.ip[1], f.ip[2], f.ip[3])
	}
	return resp
}

// TestCustomDNSServers — with Settings → Network → DNS custom servers enabled, a hostname only the
// custom server knows resolves and the request reaches the origin; with the toggle off the very
// same request fails (the system resolver has never heard of it).
func TestCustomDNSServers(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "resolved by the custom server")
	}))
	defer origin.Close()
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "http://"))
	var port int
	fmt.Sscanf(portStr, "%d", &port)
	dns := startFakeDNS(t, "custom-dns.test", net.ParseIP("127.0.0.1"))

	s := defaultSettings()
	s.DNSCustomServers = true
	s.DNSServers = []string{fmt.Sprintf("127.0.0.1:%d", dns.port())}
	eng, _, _ := testEngine(t, s)
	status, _, body, _, err := eng.doUpstream("http", "custom-dns.test", port, "GET", "/x", nil, nil, false, true)
	if err != nil {
		t.Fatalf("send with custom DNS servers failed: %v", err)
	}
	if status != 200 || !strings.Contains(string(body), "resolved by the custom server") {
		t.Fatalf("status=%d body=%q", status, body)
	}
	if len(dns.seen) == 0 {
		t.Fatalf("the custom DNS server was never queried")
	}

	// Toggle off: the same hostname must not resolve.
	s2 := defaultSettings()
	s2.DNSCustomServers = false
	s2.DNSServers = []string{fmt.Sprintf("127.0.0.1:%d", dns.port())}
	eng2, _, _ := testEngine(t, s2)
	if _, _, _, _, derr := eng2.doUpstream("http", "custom-dns.test", port, "GET", "/x", nil, nil, false, true); derr == nil {
		t.Fatalf("with the custom DNS toggle off the name should not resolve")
	}
}

// TestNormalizeSettingsKeepsValidDNSServersAndProtocol — the settings normaliser trims junk,
// defaults the DNS port to 53, dedupes, and leaves the toggle off when no server survives.
func TestNormalizeSettingsKeepsValidDNSServersAndProtocol(t *testing.T) {
	s := defaultSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{
		{Enabled: true, DestinationHost: " * ", ProxyHost: " 127.0.0.1 ", ProxyPort: 1080, Protocol: " SOCKS5 "},
		{Enabled: true, DestinationHost: "x.test", ProxyHost: "127.0.0.1", ProxyPort: 8080, Protocol: "weird"},
	}
	s.DNSCustomServers = true
	s.DNSServers = []string{" 1.1.1.1 ", "1.1.1.1:53", "not-an-ip", "8.8.8.8:5353", ""}
	s = normalizeSettings(s)
	if len(s.UpstreamProxyRules) != 2 {
		t.Fatalf("rules: %+v", s.UpstreamProxyRules)
	}
	if s.UpstreamProxyRules[0].Protocol != "socks5" || s.UpstreamProxyRules[0].DestinationHost != "*" {
		t.Fatalf("socks5 rule not normalised: %+v", s.UpstreamProxyRules[0])
	}
	if s.UpstreamProxyRules[1].Protocol != "" {
		t.Fatalf("unknown protocol should fall back to the HTTP default: %+v", s.UpstreamProxyRules[1])
	}
	if got := strings.Join(s.DNSServers, ","); got != "1.1.1.1:53,8.8.8.8:5353" {
		t.Fatalf("dns servers = %q", got)
	}
	if !s.DNSCustomServers {
		t.Fatalf("toggle should stay on with valid servers")
	}
	s2 := normalizeSettings(Settings{DNSCustomServers: true, DNSServers: []string{"bogus"}})
	if s2.DNSCustomServers || len(s2.DNSServers) != 0 {
		t.Fatalf("empty server list should switch the toggle off: %+v %v", s2.DNSCustomServers, s2.DNSServers)
	}
}
