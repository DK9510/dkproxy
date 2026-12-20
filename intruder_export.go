package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// buildIntruderRunReport renders one Intruder run's results table as CSV or JSON. R79 P21 — the
// attack window's Save button exports the table it is showing (Burp's Save next to Attack).
func buildIntruderRunReport(run IntruderRun, format string) (content string, ext string, err error) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "json":
		b, merr := json.MarshalIndent(run, "", "  ")
		if merr != nil {
			return "", "", merr
		}
		return string(b), "json", nil
	case "", "csv":
		var buf bytes.Buffer
		w := csv.NewWriter(&buf)
		head := []string{"Request #", "Payload", "Status code", "Time of day", "Response received (ms)",
			"Response completed (ms)", "Timeout", "Error", "Length", "Comment", "Grep match", "Grep extract", "Grep payloads"}
		if err := w.Write(head); err != nil {
			return "", "", err
		}
		for _, r := range run.Results {
			clock := ""
			if r.StartedAt > 0 {
				clock = time.UnixMilli(r.StartedAt).Format("15:04:05")
			}
			status := ""
			if r.Status > 0 {
				status = strconv.Itoa(r.Status)
			}
			timeout := ""
			if r.TimedOut {
				timeout = "Yes"
			}
			row := []string{
				strconv.Itoa(r.Index + 1),
				strings.Join(r.Payloads, " | "),
				status,
				clock,
				strconv.FormatInt(r.ResponseReceivedMs, 10),
				strconv.FormatInt(r.ResponseCompletedMs, 10),
				timeout,
				r.Error,
				strconv.Itoa(r.BodyLen),
				r.Comment,
				strings.Join(r.GrepMatch, ", "),
				strings.Join(r.GrepExtract, ", "),
				strings.Join(r.GrepPayloads, ", "),
			}
			if err := w.Write(row); err != nil {
				return "", "", err
			}
		}
		w.Flush()
		if err := w.Error(); err != nil {
			return "", "", err
		}
		return buf.String(), "csv", nil
	}
	return "", "", fmt.Errorf("unknown export format %q (use csv or json)", format)
}

// ExportIntruderRun saves one Intruder run's results table as CSV or JSON and returns where it
// went. In the desktop app it asks for a path with the native save dialog; when no native dialog
// is available (headless/server build, tests) the file is written to <project>/exports/ instead.
// R79 P21.
func (a *App) ExportIntruderRun(runID int64, format string) (string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return "", err
	}
	run, err := store.GetIntruderRun(runID)
	if err != nil {
		return "", err
	}
	content, ext, err := buildIntruderRunReport(run, format)
	if err != nil {
		return "", err
	}
	name := fmt.Sprintf("dkproxy-intruder-run-%d.%s", run.ID, ext)
	path := ""
	if a.wailsApp != nil {
		fd := fileDialog{Title: "Save Intruder results", Filename: name, FilterName: strings.ToUpper(ext), Pattern: "*." + ext, Save: true}
		p, derr := a.pickDialog(fd)
		if derr == nil {
			if p == "" {
				return "", fmt.Errorf("cancelled")
			}
			path = p
		} else if !errors.Is(derr, errDialogNotReady) && !strings.Contains(strings.ToLower(derr.Error()), "not available in server mode") {
			return "", derr
		}
	}
	if path == "" {
		// no native dialog (server/headless build, tests): write into <project>/exports/
		dir := filepath.Join(store.Dir(), "exports")
		if merr := os.MkdirAll(dir, 0o755); merr != nil {
			return "", merr
		}
		path = filepath.Join(dir, name)
	}
	if werr := os.WriteFile(path, []byte(content), 0o644); werr != nil {
		return "", werr
	}
	return path, nil
}
