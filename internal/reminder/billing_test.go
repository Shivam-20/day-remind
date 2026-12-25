package reminder

import (
	"testing"
	"time"
)

func TestNextBillingDueClampsShortMonthsThenReturnsToAnchor(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Fatal(err)
	}
	due := time.Date(2026, 1, 31, 9, 0, 0, 0, loc)
	now := time.Date(2026, 2, 2, 12, 0, 0, 0, loc)
	next, ok := NextBillingDue(due, "Asia/Kolkata", RecurMonthly, 31, now)
	if !ok {
		t.Fatal("expected a next due")
	}
	got := next.In(loc)
	if got.Format("2006-01-02 15:04") != "2026-02-28 09:00" {
		t.Fatalf("short month = %s, want 2026-02-28 09:00", got.Format("2006-01-02 15:04"))
	}

	// Paying the February occurrence after it has passed returns to the 31st.
	later := time.Date(2026, 3, 1, 8, 0, 0, 0, loc)
	back, ok := NextBillingDue(next, "Asia/Kolkata", RecurMonthly, 31, later)
	if !ok {
		t.Fatal("expected March")
	}
	if back.In(loc).Format("2006-01-02 15:04") != "2026-03-31 09:00" {
		t.Fatalf("return to anchor = %s, want 2026-03-31 09:00", back.In(loc).Format("2006-01-02 15:04"))
	}
}

func TestNextBillingDueSkipsMissedMonthsWithoutHistory(t *testing.T) {
	loc := mustLoc(t, "Asia/Kolkata")
	due := time.Date(2026, 1, 31, 9, 0, 0, 0, loc)
	now := time.Date(2026, 4, 2, 12, 0, 0, 0, loc)
	next, ok := NextBillingDue(due, "Asia/Kolkata", RecurMonthly, 31, now)
	if !ok {
		t.Fatal("expected a next due")
	}
	if got := next.In(loc).Format("2006-01-02 15:04"); got != "2026-04-30 09:00" {
		t.Fatalf("late pay = %s, want 2026-04-30 09:00", got)
	}
}

func TestNextBillingDuePaidEarlyMovesToFollowingCycle(t *testing.T) {
	loc := mustLoc(t, "Asia/Kolkata")
	due := time.Date(2026, 3, 31, 9, 0, 0, 0, loc)
	now := time.Date(2026, 3, 10, 9, 0, 0, 0, loc)
	next, ok := NextBillingDue(due, "Asia/Kolkata", RecurMonthly, 31, now)
	if !ok {
		t.Fatal("expected a next due")
	}
	if got := next.In(loc).Format("2006-01-02 15:04"); got != "2026-04-30 09:00" {
		t.Fatalf("early pay = %s, want 2026-04-30 09:00", got)
	}
}

func TestNextBillingDueYearlyKeepsLeapDay(t *testing.T) {
	loc := mustLoc(t, "Asia/Kolkata")
	due := time.Date(2024, 2, 29, 9, 0, 0, 0, loc)
	now := time.Date(2025, 1, 1, 0, 0, 0, 0, loc)
	next, ok := NextBillingDue(due, "Asia/Kolkata", RecurYearly, 29, now)
	if !ok {
		t.Fatal("expected 2025")
	}
	if got := next.In(loc).Format("2006-01-02"); got != "2025-02-28" {
		t.Fatalf("non-leap = %s, want 2025-02-28", got)
	}
	now = time.Date(2028, 1, 1, 0, 0, 0, 0, loc)
	leap, ok := NextBillingDue(due, "Asia/Kolkata", RecurYearly, 29, now)
	if !ok {
		t.Fatal("expected 2028")
	}
	if got := leap.In(loc).Format("2006-01-02"); got != "2028-02-29" {
		t.Fatalf("leap return = %s, want 2028-02-29", got)
	}
}

func TestNormalMonthlyRecurrenceDoesNotUseBillingClamp(t *testing.T) {
	due := time.Date(2026, 1, 31, 9, 0, 0, 0, time.UTC)
	next, ok := NextDue(due, "UTC", RecurMonthly)
	if !ok {
		t.Fatal("expected a next due")
	}
	if next.Month() == time.February && next.Day() == 28 {
		t.Fatal("ordinary monthly reminders must keep AddDate, not the billing clamp")
	}
}

func TestWarnOpen(t *testing.T) {
	now := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	if WarnOpen(now.Add(3*24*time.Hour), now, 3) != true {
		t.Fatal("a bill due in 3 days should warn when 3 days is selected")
	}
	if WarnOpen(now.Add(4*24*time.Hour), now, 3) {
		t.Fatal("a bill due in 4 days is outside a 3-day warning")
	}
	if WarnOpen(now.Add(2*24*time.Hour), now, 1) {
		t.Fatal("a 1-day warning must not fire two days early")
	}
	if WarnOpen(now.Add(-time.Hour), now, 3) {
		t.Fatal("an already due bill is covered by the due notice, not the early warning")
	}
	if WarnOpen(now.Add(24*time.Hour), now, 0) {
		t.Fatal("no early warning must stay quiet")
	}
}

func TestParseAndFormatAmount(t *testing.T) {
	minor, err := ParseAmount("15,000.5")
	if err != nil {
		t.Fatal(err)
	}
	if minor != 1_500_050 {
		t.Fatalf("minor = %d", minor)
	}
	if got := FormatAmount(minor, "INR"); got != "₹15,000.50" {
		t.Fatalf("format = %q", got)
	}
	if _, err := ParseAmount("10.555"); err == nil {
		t.Fatal("three decimal places must be rejected")
	}
	if _, err := NormalizeBilling(BillingInput{AmountMinor: 100, Currency: "INR"}); err == nil {
		t.Fatal("amount on an ordinary reminder must be rejected")
	}
}

func mustLoc(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}
