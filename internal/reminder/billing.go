package reminder

import (
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	KindBill         = "bill"
	KindSubscription = "subscription"

	// maxAmountMinor is 10 billion in major units at two decimal places.
	maxAmountMinor int64 = 1_000_000_000_000
)

// ValidWarnDays reports whether n is no early warning, 1 day, or 3 days.
func ValidWarnDays(n int) bool {
	return n == 0 || n == 1 || n == 3
}

// WarnOpen reports whether an early warning should fire now. The due notice
// covers a bill that is already due, and a date further out than the chosen
// lead stays quiet.
func WarnOpen(fire, now time.Time, days int) bool {
	if !ValidWarnDays(days) || days == 0 {
		return false
	}
	if !fire.After(now) {
		return false
	}
	return !fire.After(now.Add(time.Duration(days) * 24 * time.Hour))
}

// IsBilling reports whether kind is a bill or a subscription.
func IsBilling(kind string) bool {
	return kind == KindBill || kind == KindSubscription
}

// BillingInput is the money and cadence attached to a reminder. An empty Kind
// means an ordinary reminder: amount, currency and billing day must all be empty.
type BillingInput struct {
	Kind        string
	AmountMinor int64
	Currency    string
	BillingDay  int
	WarnDays    int
	Recurrence  string
	DueAt       time.Time
	Timezone    string
}

// Billing is the normalized money fields stored on a reminder.
type Billing struct {
	Kind        string
	AmountMinor int64
	Currency    string
	BillingDay  int
	WarnDays    int
	Recurrence  string
}

// NormalizeBilling checks a bill or subscription and fills the monthly anchor
// from the due date when the caller did not set one. Ordinary reminders pass
// through with their existing recurrence unchanged.
func NormalizeBilling(in BillingInput) (Billing, error) {
	kind := strings.ToLower(strings.TrimSpace(in.Kind))
	if !ValidWarnDays(in.WarnDays) {
		return Billing{}, errors.New("early warning must be none, 1 day, or 3 days")
	}
	if kind == "" {
		if in.AmountMinor != 0 || strings.TrimSpace(in.Currency) != "" || in.BillingDay != 0 || in.WarnDays != 0 {
			return Billing{}, errors.New("amount is only for bills and subscriptions")
		}
		recur := strings.TrimSpace(in.Recurrence)
		if !ValidRecurrence(recur) {
			return Billing{}, errors.New("unknown recurrence")
		}
		return Billing{Recurrence: recur}, nil
	}
	if !IsBilling(kind) {
		return Billing{}, errors.New("unknown kind")
	}
	recur := strings.TrimSpace(in.Recurrence)
	if recur == "" {
		recur = RecurMonthly
	}
	if recur != RecurMonthly && recur != RecurYearly {
		return Billing{}, errors.New("bills and subscriptions repeat monthly or yearly")
	}
	if in.AmountMinor <= 0 {
		return Billing{}, errors.New("amount must be greater than zero")
	}
	if in.AmountMinor > maxAmountMinor {
		return Billing{}, errors.New("amount is too large")
	}
	currency := strings.ToUpper(strings.TrimSpace(in.Currency))
	if len(currency) != 3 || !isLetters(currency) {
		return Billing{}, errors.New("currency must be a 3-letter code")
	}
	day := in.BillingDay
	if day == 0 {
		day = in.DueAt.In(location(in.Timezone)).Day()
	}
	if day < 1 || day > 31 {
		return Billing{}, errors.New("billing day must be from 1 to 31")
	}
	return Billing{
		Kind:        kind,
		AmountMinor: in.AmountMinor,
		Currency:    currency,
		BillingDay:  day,
		WarnDays:    in.WarnDays,
		Recurrence:  recur,
	}, nil
}

// ParseAmount reads a major-unit amount such as "15000" or "15000.50" into
// minor units. At most two decimal places are accepted.
func ParseAmount(raw string) (int64, error) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), ",", "")
	if s == "" {
		return 0, errors.New("amount is required")
	}
	s = strings.TrimPrefix(s, "+")
	if strings.ContainsAny(s, "eE") {
		return 0, errors.New("amount must be a plain number")
	}
	whole, frac, hasFrac := strings.Cut(s, ".")
	if whole == "" || !allDigits(whole) {
		return 0, errors.New("amount must be a positive number")
	}
	if hasFrac {
		if frac == "" || len(frac) > 2 || !allDigits(frac) {
			return 0, errors.New("amount can have at most 2 decimal places")
		}
		frac = (frac + "00")[:2]
	} else {
		frac = "00"
	}
	w, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return 0, errors.New("amount is too large")
	}
	f, err := strconv.ParseInt(frac, 10, 64)
	if err != nil {
		return 0, errors.New("amount is too large")
	}
	if w > (1<<63-1-f)/100 {
		return 0, errors.New("amount is too large")
	}
	return w*100 + f, nil
}

// FormatAmount renders minor units with two decimals. Known currencies get a
// symbol; every other code is shown in front of the number.
func FormatAmount(minor int64, currency string) string {
	sign := ""
	if minor < 0 {
		sign = "-"
		minor = -minor
	}
	whole := minor / 100
	frac := minor % 100
	num := groupThousands(whole) + "." + strconv.FormatInt(frac+100, 10)[1:]
	code := strings.ToUpper(strings.TrimSpace(currency))
	switch code {
	case "INR":
		return sign + "₹" + num
	case "USD":
		return sign + "$" + num
	case "EUR":
		return sign + "€" + num
	case "GBP":
		return sign + "£" + num
	default:
		if code == "" {
			return sign + num
		}
		return sign + code + " " + num
	}
}

// NextBillingDue is the next charge after the current due. The anchor day is
// kept across short months: day 31 lands on the last day, then returns to 31.
// The result is the first such date strictly after both the current due and now.
// Ordinary reminder recurrence must not use this; it keeps AddDate.
func NextBillingDue(due time.Time, tz, recur string, anchorDay int, now time.Time) (time.Time, bool) {
	if recur != RecurMonthly && recur != RecurYearly {
		return time.Time{}, false
	}
	loc := location(tz)
	local := due.In(loc)
	if anchorDay < 1 || anchorDay > 31 {
		anchorDay = local.Day()
	}
	year, month := local.Year(), local.Month()
	hour, min, sec := local.Clock()
	nsec := local.Nanosecond()
	limit := now.UTC()
	for i := 0; i < 480; i++ {
		if recur == RecurYearly {
			year++
		} else {
			month++
			if month > 12 {
				month = 1
				year++
			}
		}
		next := billingDate(year, month, anchorDay, hour, min, sec, nsec, loc)
		if next.After(due) && next.After(limit) {
			return next.UTC(), true
		}
	}
	return time.Time{}, false
}

func billingDate(year int, month time.Month, anchorDay, hour, min, sec, nsec int, loc *time.Location) time.Time {
	last := time.Date(year, month+1, 0, 0, 0, 0, 0, loc).Day()
	day := anchorDay
	if day > last {
		day = last
	}
	return time.Date(year, month, day, hour, min, sec, nsec, loc)
}

func location(tz string) *time.Location {
	loc, err := time.LoadLocation(tz)
	if err != nil || loc == nil {
		return time.UTC
	}
	return loc
}

func groupThousands(n int64) string {
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		return s
	}
	var b strings.Builder
	rem := len(s) % 3
	if rem > 0 {
		b.WriteString(s[:rem])
	}
	for i := rem; i < len(s); i += 3 {
		if b.Len() > 0 {
			b.WriteByte(',')
		}
		b.WriteString(s[i : i+3])
	}
	return b.String()
}

func isLetters(s string) bool {
	for _, r := range s {
		if !unicode.IsLetter(r) {
			return false
		}
	}
	return s != ""
}

func allDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
