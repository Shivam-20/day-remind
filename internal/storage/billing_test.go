package storage

import (
	"context"
	"testing"
	"time"

	"github.com/shivam-20/day-remind/internal/reminder"
	"go.mongodb.org/mongo-driver/bson"
)

func TestAcknowledgeBillingAdvancesOnceAndClearsClaim(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	user := newTestUser(t, db, ctx)

	loc, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Fatal(err)
	}
	due := time.Date(2026, 1, 31, 9, 0, 0, 0, loc)
	item, err := db.CreateReminder(ctx, user.ID, reminder.CreateInput{
		Title:       "Rent",
		DueAt:       due,
		Timezone:    "Asia/Kolkata",
		Kind:        reminder.KindBill,
		AmountMinor: 1_500_000,
		Currency:    "inr",
		Recurrence:  reminder.RecurMonthly,
	})
	if err != nil {
		t.Fatal(err)
	}
	if item.Currency != "INR" || item.BillingDay != 31 || item.AmountMinor != 1_500_000 {
		t.Fatalf("stored billing = %+v", item)
	}
	claimed, err := db.ClaimReminderNotification(ctx, item.ID, KindDue)
	if err != nil || !claimed {
		t.Fatalf("claim = %v %v", claimed, err)
	}

	now := time.Date(2026, 4, 2, 12, 0, 0, 0, loc)
	first, err := db.AcknowledgeBilling(ctx, user.ID, item.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	if got := first.DueAt.In(loc).Format("2006-01-02 15:04"); got != "2026-04-30 09:00" {
		t.Fatalf("next due = %s, want 2026-04-30 09:00", got)
	}
	if first.SentDueAt != nil || first.SentAdvanceAt != nil {
		t.Fatal("acknowledging a bill must clear delivery claims")
	}

	// A second acknowledgement that still names the old due must not skip another cycle.
	res, err := db.collection("reminders").UpdateOne(ctx,
		bson.M{"_id": item.ID, "user_id": user.ID, "due_at": item.DueAt, "status": reminder.StatusScheduled},
		bson.M{"$set": bson.M{"due_at": time.Date(2026, 5, 31, 3, 30, 0, 0, time.UTC)}},
	)
	if err != nil {
		t.Fatal(err)
	}
	if res.MatchedCount != 0 {
		t.Fatal("stale due date must not match after the cycle moved")
	}
	again, err := db.GetReminder(ctx, user.ID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !again.DueAt.Equal(first.DueAt) {
		t.Fatalf("due moved on a stale acknowledgement: %s", again.DueAt)
	}

	other := newTestUser(t, db, ctx)
	if _, err := db.GetReminder(ctx, other.ID, item.ID); err != ErrNotFound {
		t.Fatalf("other user read = %v, want not found", err)
	}
}

func TestSubscriptionPauseCancelAndRestore(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	user := newTestUser(t, db, ctx)
	due := time.Now().UTC().Add(-time.Hour)
	item, err := db.CreateReminder(ctx, user.ID, reminder.CreateInput{
		Title:       "Netflix",
		DueAt:       due,
		Timezone:    "UTC",
		Kind:        reminder.KindSubscription,
		AmountMinor: 64900,
		Currency:    "INR",
		Recurrence:  reminder.RecurMonthly,
	})
	if err != nil {
		t.Fatal(err)
	}
	paused, err := db.PauseReminder(ctx, user.ID, item.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcknowledgeBilling(ctx, user.ID, paused.ID, time.Now().UTC()); err == nil {
		t.Fatal("a paused subscription must not advance")
	}
	resumed, err := db.ResumeReminder(ctx, user.ID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !resumed.DueAt.Equal(item.DueAt) {
		t.Fatal("resume must not move the due date")
	}
	cancelled, err := db.CancelSubscription(ctx, user.ID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != reminder.StatusCancelled {
		t.Fatalf("status = %s", cancelled.Status)
	}
	pending, err := db.ListPendingReminders(ctx, KindDue, time.Now().UTC().Add(time.Hour), 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range pending {
		if p.ID == item.ID {
			t.Fatal("cancelled subscription must not be pending")
		}
	}
	restored, err := db.RestoreBilling(ctx, user.ID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Status != reminder.StatusScheduled || !restored.DueAt.Equal(item.DueAt) {
		t.Fatalf("restore = status %s due %s", restored.Status, restored.DueAt)
	}
	bill, err := db.CreateReminder(ctx, user.ID, reminder.CreateInput{
		Title: "Rent", DueAt: time.Now().UTC().Add(24 * time.Hour), Timezone: "UTC",
		Kind: reminder.KindBill, AmountMinor: 100, Currency: "INR", Recurrence: reminder.RecurMonthly,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.CancelSubscription(ctx, user.ID, bill.ID); err == nil {
		t.Fatal("a bill must not use subscription cancel")
	}
}
