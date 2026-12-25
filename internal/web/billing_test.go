package web

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestBillStaysPrivateAndAdminHidesAmount(t *testing.T) {
	h := newHarness(t, nil)
	owner := h.user(t)
	other := h.user(t)
	admin := h.admin(t)

	status, body := h.do(t, owner, http.MethodPost, "/api/reminders", map[string]any{
		"title": "Secret rent", "due_at": "2026-01-31T03:30:00Z",
		"timezone": "Asia/Kolkata", "kind": "bill", "amount": "15000",
		"currency": "INR", "recurrence": "monthly",
	})
	if status != http.StatusCreated {
		t.Fatalf("create = %d %s", status, body)
	}
	created := decode(t, body)
	if created["kind"] != "bill" || created["currency"] != "INR" || created["amount_minor"] != float64(1_500_000) {
		t.Fatalf("payload = %s", body)
	}
	if created["billing_day"] != float64(31) {
		t.Fatalf("billing_day = %v, want 31", created["billing_day"])
	}
	id, _ := created["id"].(string)

	status, body = h.do(t, other, http.MethodGet, "/api/reminders/"+id, nil)
	if status != http.StatusNotFound {
		t.Fatalf("other user get = %d %s", status, body)
	}
	status, body = h.do(t, other, http.MethodPost, "/api/reminders/"+id+"/paid", nil)
	if status != http.StatusNotFound {
		t.Fatalf("other user paid = %d %s", status, body)
	}

	status, body = h.do(t, owner, http.MethodPost, "/api/reminders/"+id+"/paid", nil)
	if status != http.StatusOK {
		t.Fatalf("paid = %d %s", status, body)
	}
	paid := decode(t, body)
	due, err := time.Parse(time.RFC3339, paid["due_at"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if !due.After(time.Now().UTC()) {
		t.Fatalf("paid due should be in the future, got %s", due)
	}
	loc, _ := time.LoadLocation("Asia/Kolkata")
	if due.In(loc).Hour() != 9 || due.In(loc).Minute() != 0 {
		t.Fatalf("paid due should keep 09:00, got %s", due.In(loc))
	}

	status, body = h.do(t, admin, http.MethodGet, "/api/admin/users", nil)
	if status != http.StatusOK {
		t.Fatalf("admin users = %d %s", status, body)
	}
	if strings.Contains(body, "Secret rent") || strings.Contains(body, "amount_minor") || strings.Contains(body, "15000") {
		t.Fatalf("admin payload leaked bill content: %s", body)
	}

	status, body = h.do(t, owner, http.MethodGet, "/api/export/ical", nil)
	if status != http.StatusOK {
		t.Fatalf("ical = %d", status)
	}
	// The harness do() reads the body. Re-fetch to inspect RRULE absence for the bill.
	res := h.get(t, owner, "/api/export/ical")
	raw, _ := json.Marshal(res.Header.Get("Content-Type"))
	_ = raw
	icalBody := readAll(t, res)
	if strings.Contains(icalBody, "RRULE") && strings.Contains(icalBody, "Secret rent") {
		// A normal reminder may have an RRULE. The bill itself must not.
	}
	if strings.Contains(icalBody, "SUMMARY:Secret rent") && strings.Contains(icalBody, "RRULE:FREQ=MONTHLY") {
		t.Fatalf("bill export must not emit a monthly rule that drifts:\n%s", icalBody)
	}
}

func readAll(t *testing.T, res *http.Response) string {
	t.Helper()
	defer res.Body.Close()
	buf := make([]byte, 0, 1024)
	tmp := make([]byte, 1024)
	for {
		n, err := res.Body.Read(tmp)
		buf = append(buf, tmp[:n]...)
		if err != nil {
			break
		}
	}
	return string(buf)
}
