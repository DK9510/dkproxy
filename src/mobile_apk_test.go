package main

// R79 P44 — mobile / APK proxy setup (F-217): the device-usable listener address, the CA certificate
// for a device install (fingerprint + Android subject_hash_old file name) and the command blocks.

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// testCertPEM is a fixed certificate generated once with
//
//	openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=dkproxy test CA/O=dkproxy"
//
// Its subject_hash_old (2fe216e6) was read from `openssl x509 -noout -subject_hash_old` so the Go
// implementation of the Android system-store file name is pinned to OpenSSL's value.
const testCertPEM = "-----BEGIN CERTIFICATE-----\nMIIDOTCCAiGgAwIBAgIUS8pEZFOQygk9Ta0cEXqKXMFT/04wDQYJKoZIhvcNAQEL\nBQAwLDEYMBYGA1UEAwwPZGtwcm94eSB0ZXN0IENBMRAwDgYDVQQKDAdka3Byb3h5\nMB4XDTI2MTIyNDA3NTcyN1oXDTM2MTIyMTA3NTcyN1owLDEYMBYGA1UEAwwPZGtw\ncm94eSB0ZXN0IENBMRAwDgYDVQQKDAdka3Byb3h5MIIBIjANBgkqhkiG9w0BAQEF\nAAOCAQ8AMIIBCgKCAQEAmlquxwmZznFfHBr2g9fBzdcNftgvK0HDQqw8ytmWOPsu\nZx5OZmlOaPpinUSeESsOCvJSiXchJAlFSXjRegorTjHe2IoEKudQdPiW//FrXC16\nM6d9+iPaUYQInfYGIJzHDXN70XymYwlnaV6FVIKEw1/Soi0AQPzdD5oFFPVqpos3\niLOWOHA969vMXufuLQ7EInwbPDGaAcy1gr5EOQJ1LWUMNoJp3dsIi2tFJ/om3P5Q\nYjWj8G3EW15c3jYiixijQ17iX9fbVvvLJI9+jGK0FE1TpLFHGPhXuQGQmZ9YWHEh\nmBT500atfxt8QMUj/QwWK/dV0T5H5aTo/LRdQnNhpQIDAQABo1MwUTAdBgNVHQ4E\nFgQUqYdBVDy6zlhWgIGEL4S6sxDJL/IwHwYDVR0jBBgwFoAUqYdBVDy6zlhWgIGE\nL4S6sxDJL/IwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAKjM9\nJISAKbU94Gkwc4GzD9Nx7MMRiguPsUSekrpndBQzkUxuq/3HTHV2u/9AOe3k7Z5Q\nS0QmJyEYVw5eeugrH/8r5LDWlmK+ik50/LxT6AiubVhi43gq3j4rzrh8pypJwKZ9\nhmypBM9I5rizRyvJsM3h67mck09fn/epdqQzPOxe5HpBfVUB9qFL3lsWazbPvyBb\n7xVvS4/K1ym8kgd+ckHPYilc2t2hweVM0oCmwj0XgoZ0+ofwSIq190WEq/pPD/Pe\nSsDRvWkEnI+u2/WU4ZivoW+HvaISCMhtOnngZJ8Rcq8LTIr0I7I2i1TX4BQDtkCi\npZ4eNTRuIP6TeEByjA==\n-----END CERTIFICATE-----\n"

func TestSubjectHashOldMatchesOpenSSL(t *testing.T) {
	blk, _ := pem.Decode([]byte(testCertPEM))
	if blk == nil {
		t.Fatalf("test certificate did not decode")
	}
	cert, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		t.Fatalf("parse certificate: %v", err)
	}
	if got := subjectHashOld(cert); got != "2fe216e6" {
		t.Fatalf("subjectHashOld = %q, want OpenSSL's 2fe216e6", got)
	}
}

func TestProxyNetworkInfoAndDeviceCert(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}

	info := app.GetProxyNetworkInfo()
	if info.BindHost != "127.0.0.1" || !info.LoopbackOnly {
		t.Fatalf("loopback listener should report LoopbackOnly: %+v", info)
	}
	if info.Port <= 0 || info.Addr != "127.0.0.1:"+fmt.Sprintf("%d", info.Port) {
		t.Fatalf("listener address wrong: %+v", info)
	}
	if want := "10.0.2.2:" + fmt.Sprintf("%d", info.Port); info.EmulatorAddr != want {
		t.Fatalf("emulator alias = %q, want %q", info.EmulatorAddr, want)
	}
	sum := sha256.Sum256(ca.CertDER())
	if info.CAFingerprint != hex.EncodeToString(sum[:]) {
		t.Fatalf("CA fingerprint mismatch: %q", info.CAFingerprint)
	}
	if len(info.CADeviceFile) != 10 || !strings.HasSuffix(info.CADeviceFile, ".0") {
		t.Fatalf("Android system-store file name wrong: %q", info.CADeviceFile)
	}
	if info.CACertPath != ca.CertPath() {
		t.Fatalf("CA path = %q, want %q", info.CACertPath, ca.CertPath())
	}

	// all-interfaces bind is what a physical device needs
	s := eng.Settings()
	s.ProxyHost = "0.0.0.0"
	eng.UpdateSettings(s)
	if info2 := app.GetProxyNetworkInfo(); info2.LoopbackOnly || info2.BindHost != "0.0.0.0" {
		t.Fatalf("0.0.0.0 bind should not be loopback-only: %+v", info2)
	}
	if normalizeSettings(Settings{ProxyHost: "0.0.0.0"}).ProxyHost != "0.0.0.0" {
		t.Fatalf("normalizeSettings must keep an all-interfaces bind")
	}

	// the device certificate: written into the project ca folder, valid PEM, same certificate
	path, err := app.WriteDeviceCACert()
	if err != nil {
		t.Fatalf("WriteDeviceCACert: %v", err)
	}
	if filepath.Base(path) != "dkproxy-ca.crt" || filepath.Dir(path) != ca.Dir() {
		t.Fatalf("device cert path = %q", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read device cert: %v", err)
	}
	blk, _ := pem.Decode(raw)
	if blk == nil {
		t.Fatalf("device cert is not PEM")
	}
	if string(blk.Bytes) != string(ca.CertDER()) {
		t.Fatalf("device cert is not the project CA")
	}
	if _, err := app.WriteDeviceCACert(); err != nil {
		t.Fatalf("second WriteDeviceCACert: %v", err)
	}
}

func TestMobileSetupCommandsUseLiveValues(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	if _, err := app.WriteDeviceCACert(); err != nil {
		t.Fatalf("WriteDeviceCACert: %v", err)
	}
	setup := app.GetMobileSetup()
	info, _ := setup["info"].(ProxyNetworkInfo)
	cmds, _ := setup["commands"].([]map[string]string)
	if len(cmds) < 8 {
		t.Fatalf("expected the full command set, got %d", len(cmds))
	}
	all := ""
	for _, c := range cmds {
		all += c["title"] + "\n" + c["note"] + "\n" + c["cmd"] + "\n"
		if strings.TrimSpace(c["cmd"]) == "" {
			t.Fatalf("empty command in %q", c["title"])
		}
	}
	port := fmt.Sprintf("%d", info.Port)
	if !strings.Contains(all, "adb shell settings put global http_proxy :0") {
		t.Fatalf("missing the clear-proxy command")
	}
	if !strings.Contains(all, "10.0.2.2:"+port) {
		t.Fatalf("missing the emulator alias command (port %s)", port)
	}
	if !strings.Contains(all, info.CADeviceFile) {
		t.Fatalf("system-cert command should name the real Android store file %q", info.CADeviceFile)
	}
	if !strings.Contains(all, "dkproxy-ca.crt") {
		t.Fatalf("user-cert command should push the written .crt file")
	}
	if !strings.Contains(all, "Support invisible proxying") {
		t.Fatalf("the ignore-the-proxy command should point at Support invisible proxying")
	}

	line := DescribeProxyListener(Settings{ProxyHost: "0.0.0.0", ProxyPort: 8080, ProxyInvisible: true, ProxyForceTLS: true, ProxyRedirectHost: "10.0.0.5", ProxyRedirectPort: 443})
	for _, want := range []string{"0.0.0.0:8080", "redirect → 10.0.0.5:443", "force TLS", "invisible proxying"} {
		if !strings.Contains(line, want) {
			t.Fatalf("DescribeProxyListener = %q, missing %q", line, want)
		}
	}
	if got := DescribeProxyListener(Settings{ProxyHost: "127.0.0.1", ProxyPort: 8080}); got != "127.0.0.1:8080" {
		t.Fatalf("plain listener line = %q", got)
	}
}
