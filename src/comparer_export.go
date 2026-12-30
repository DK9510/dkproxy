package main

// R78 C6 — Comparer diff export.
//
// The diff itself is computed in the browser (App.CompareText) and drawn in the Comparer view; there
// was no way to take the result out of the app. buildComparerReport renders the same comparison as
// a plain-text report so it can be saved and attached to a finding, and ExportComparerDiff puts it
// on disk through the native save dialog (the same dialog pattern as the issues report and the
// Intruder attack export).

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// buildComparerReport renders one comparison as a plain-text report: a small header with the mode
// and the counts, then every diff line prefixed with '=' (unchanged), '+' (only on the right) or
// '-' (only on the left).
func buildComparerReport(left, right, mode string) string {
	res := CompareText(left, right, mode)
	var b strings.Builder
	b.WriteString("dkproxy — Comparer diff report\n")
	b.WriteString("Generated: " + time.Now().Format(time.RFC3339) + "\n")
	b.WriteString(fmt.Sprintf("Mode: %s\n", res.Mode))
	b.WriteString(fmt.Sprintf("Left length: %d bytes · Right length: %d bytes\n", res.LeftLen, res.RightLen))
	b.WriteString(fmt.Sprintf("Changes: %d difference(s) · +%d added · -%d removed · %d unchanged line(s)\n", res.Differences, res.Added, res.Removed, res.Unchanged))
	if res.Normalized {
		b.WriteString("Note: the JSON was pretty-normalized before comparing (semantic mode).\n")
	}
	if res.Note != "" {
		b.WriteString("Note: " + res.Note + "\n")
	}
	if res.Error != "" {
		b.WriteString("Error: " + res.Error + "\n")
	}
	b.WriteString("\n--- diff ---\n")
	for _, ln := range res.Lines {
		mark := " "
		switch ln.Tag {
		case "insert":
			mark = "+"
		case "delete":
			mark = "-"
		}
		b.WriteString(mark + " " + ln.Value + "\n")
	}
	return b.String()
}

// ExportComparerDiff saves the comparison as a text report through the native save dialog and
// returns the chosen path. In server mode (no native dialog) it reports that instead.
func (a *App) ExportComparerDiff(left string, right string, mode string) (string, error) {
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	if strings.TrimSpace(left) == "" && strings.TrimSpace(right) == "" {
		return "", errors.New("nothing to export: both sides are empty")
	}
	content := buildComparerReport(left, right, mode)
	path, derr := a.pickDialog(fileDialog{
		Title:      "Export Comparer diff",
		Filename:   "dkproxy-comparer-diff.txt",
		FilterName: "Text report",
		Pattern:    "*.txt",
		Save:       true,
	})
	if derr != nil {
		return "", derr
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", err
	}
	return path, nil
}
