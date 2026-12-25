package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/shivam-20/day-remind/internal/reminder"
	"github.com/shivam-20/day-remind/internal/storage"
)

type createReminderRequest struct {
	Title       string          `json:"title"`
	Description string          `json:"description"`
	DueAt       string          `json:"due_at"`
	Timezone    string          `json:"timezone"`
	Priority    string          `json:"priority"`
	ListID      *string         `json:"list_id"`
	Recurrence  string          `json:"recurrence"`
	Kind        string          `json:"kind"`
	Amount      json.RawMessage `json:"amount"`
	Currency    string          `json:"currency"`
	BillingDay  int             `json:"billing_day"`
}

type updateReminderRequest struct {
	Title       *string         `json:"title"`
	Description *string         `json:"description"`
	DueAt       *string         `json:"due_at"`
	Timezone    *string         `json:"timezone"`
	Priority    *string         `json:"priority"`
	Status      *string         `json:"status"`
	Pinned      *bool           `json:"pinned"`
	ListID      *string         `json:"list_id"`
	Recurrence  *string         `json:"recurrence"`
	Kind        *string         `json:"kind"`
	Amount      json.RawMessage `json:"amount"`
	Currency    *string         `json:"currency"`
	BillingDay  *int            `json:"billing_day"`
}

type snoozeRequest struct {
	Until string `json:"until"`
}

// writeStorageError maps a storage-layer error onto the right status code, so
// a validation failure is not reported as a server fault and an internal
// database error is not echoed back to the caller.
func writeStorageError(w http.ResponseWriter, err error, fallback string) {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, storage.ErrConflict):
		writeError(w, http.StatusConflict, "conflict")
	case errors.Is(err, storage.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, fallback)
	}
}

func (s *Server) handleListReminders(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	q := r.URL.Query()
	status := strings.TrimSpace(q.Get("status"))
	if status != "" && !reminder.ValidStatus(status) {
		writeError(w, http.StatusBadRequest, "unknown status filter")
		return
	}
	f := reminder.ListFilter{UserID: userID, Status: status, Query: q.Get("q")}
	// An unparseable bound used to be dropped silently, handing back an
	// unfiltered list that looked like a successful narrow search.
	if raw := q.Get("from"); raw != "" {
		t, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "from must be RFC3339")
			return
		}
		f.From = &t
	}
	if raw := q.Get("to"); raw != "" {
		t, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "to must be RFC3339")
			return
		}
		f.To = &t
	}
	if f.From != nil && f.To != nil && f.To.Before(*f.From) {
		writeError(w, http.StatusBadRequest, "to must not be before from")
		return
	}
	items, err := s.db.ListReminders(r.Context(), f)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not list reminders")
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		out = append(out, reminderPayload(item))
	}
	writeJSON(w, http.StatusOK, map[string]any{"reminders": out})
}

func (s *Server) handleCreateReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	var body createReminderRequest
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	dueAt, err := time.Parse(time.RFC3339, body.DueAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, "due_at must be RFC3339")
		return
	}
	amount, amountSet, err := parseAmountField(body.Amount)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	in := reminder.CreateInput{
		Title:       body.Title,
		Description: body.Description,
		DueAt:       dueAt,
		Timezone:    body.Timezone,
		Priority:    body.Priority,
		Recurrence:  body.Recurrence,
		Kind:        body.Kind,
		Currency:    body.Currency,
		BillingDay:  body.BillingDay,
	}
	if amountSet {
		in.AmountMinor = amount
	}
	if body.ListID != nil && *body.ListID != "" {
		id, err := uuid.Parse(*body.ListID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid list_id")
			return
		}
		in.ListID = &id
	}
	item, err := s.db.CreateReminder(r.Context(), userID, in)
	if err != nil {
		writeStorageError(w, err, "could not create reminder")
		return
	}
	writeJSON(w, http.StatusCreated, reminderPayload(item))
}

func (s *Server) handleGetReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	item, err := s.db.GetReminder(r.Context(), userID, id)
	if err != nil {
		writeStorageError(w, err, "could not load reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleUpdateReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	var body updateReminderRequest
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	in := reminder.UpdateInput{
		Title:       body.Title,
		Description: body.Description,
		Timezone:    body.Timezone,
		Priority:    body.Priority,
		Status:      body.Status,
		Pinned:      body.Pinned,
		Recurrence:  body.Recurrence,
		Kind:        body.Kind,
		Currency:    body.Currency,
		BillingDay:  body.BillingDay,
	}
	if len(body.Amount) > 0 && string(body.Amount) != "null" {
		amount, _, err := parseAmountField(body.Amount)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		in.AmountMinor = &amount
	}
	if body.DueAt != nil {
		dueAt, err := time.Parse(time.RFC3339, *body.DueAt)
		if err != nil {
			writeError(w, http.StatusBadRequest, "due_at must be RFC3339")
			return
		}
		in.DueAt = &dueAt
	}
	if body.ListID != nil && *body.ListID != "" {
		listID, err := uuid.Parse(*body.ListID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid list_id")
			return
		}
		in.ListID = &listID
	}
	item, err := s.db.UpdateReminder(r.Context(), userID, id, in)
	if err != nil {
		writeStorageError(w, err, "could not update reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleDeleteReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	if err := s.db.DeleteReminder(r.Context(), userID, id); err != nil {
		writeStorageError(w, err, "could not delete reminder")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleDoneReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	status := reminder.StatusDone
	item, err := s.db.UpdateReminder(r.Context(), userID, id, reminder.UpdateInput{Status: &status})
	if err != nil {
		writeStorageError(w, err, "could not update reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handlePaidReminder(w http.ResponseWriter, r *http.Request) {
	s.acknowledgeKind(w, r, reminder.KindBill)
}

func (s *Server) handleChargedReminder(w http.ResponseWriter, r *http.Request) {
	s.acknowledgeKind(w, r, reminder.KindSubscription)
}

func (s *Server) acknowledgeKind(w http.ResponseWriter, r *http.Request, kind string) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	cur, err := s.db.GetReminder(r.Context(), userID, id)
	if err != nil {
		writeStorageError(w, err, "could not load reminder")
		return
	}
	if cur.Kind != kind {
		if kind == reminder.KindBill {
			writeError(w, http.StatusBadRequest, "only a bill can be marked paid")
		} else {
			writeError(w, http.StatusBadRequest, "only a subscription can be confirmed")
		}
		return
	}
	item, err := s.db.AcknowledgeBilling(r.Context(), userID, id, time.Now().UTC())
	if err != nil {
		writeStorageError(w, err, "could not update reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleCancelSubscription(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	item, err := s.db.CancelSubscription(r.Context(), userID, id)
	if err != nil {
		writeStorageError(w, err, "could not cancel subscription")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleRestoreBilling(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	item, err := s.db.RestoreBilling(r.Context(), userID, id)
	if err != nil {
		writeStorageError(w, err, "could not restore")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handlePauseReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	var body struct {
		ResumeAt *string `json:"resume_at"`
	}
	_ = decodeJSON(r, &body)
	var resumeAt *time.Time
	if body.ResumeAt != nil && *body.ResumeAt != "" {
		t, err := time.Parse(time.RFC3339, *body.ResumeAt)
		if err != nil {
			writeError(w, http.StatusBadRequest, "resume_at must be RFC3339")
			return
		}
		resumeAt = &t
	}
	item, err := s.db.PauseReminder(r.Context(), userID, id, resumeAt)
	if err != nil {
		writeStorageError(w, err, "could not pause reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleResumeReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	item, err := s.db.ResumeReminder(r.Context(), userID, id)
	if err != nil {
		writeStorageError(w, err, "could not resume reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func (s *Server) handleSnoozeReminder(w http.ResponseWriter, r *http.Request) {
	userID := userIDFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	var body snoozeRequest
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	until, err := time.Parse(time.RFC3339, body.Until)
	if err != nil {
		writeError(w, http.StatusBadRequest, "until must be RFC3339")
		return
	}
	item, err := s.db.SnoozeReminder(r.Context(), userID, id, until)
	if err != nil {
		writeStorageError(w, err, "could not snooze reminder")
		return
	}
	writeJSON(w, http.StatusOK, reminderPayload(item))
}

func reminderPayload(r reminder.Reminder) map[string]any {
	out := map[string]any{
		"id":          r.ID.String(),
		"title":       r.Title,
		"description": r.Description,
		"due_at":      r.DueAt.UTC().Format(time.RFC3339),
		"timezone":    r.Timezone,
		"status":      r.Status,
		"priority":    r.Priority,
		"recurrence":  r.Recurrence,
		"pinned":      r.Pinned,
		"created_at":  r.CreatedAt.UTC().Format(time.RFC3339),
		"updated_at":  r.UpdatedAt.UTC().Format(time.RFC3339),
	}
	if r.ListID != nil {
		out["list_id"] = r.ListID.String()
	}
	if r.SnoozedUntil != nil {
		out["snoozed_until"] = r.SnoozedUntil.UTC().Format(time.RFC3339)
	}
	if r.PausedAt != nil {
		out["paused_at"] = r.PausedAt.UTC().Format(time.RFC3339)
	}
	if r.ResumeAt != nil {
		out["resume_at"] = r.ResumeAt.UTC().Format(time.RFC3339)
	}
	if r.CompletedAt != nil {
		out["completed_at"] = r.CompletedAt.UTC().Format(time.RFC3339)
	}
	if r.Kind != "" {
		out["kind"] = r.Kind
		out["amount_minor"] = r.AmountMinor
		out["currency"] = r.Currency
		out["billing_day"] = r.BillingDay
	}
	return out
}

// parseAmountField reads an optional amount. The second result is false when
// the field was omitted.
func parseAmountField(raw json.RawMessage) (int64, bool, error) {
	if len(bytes.TrimSpace(raw)) == 0 || string(raw) == "null" {
		return 0, false, nil
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var n json.Number
		if err2 := dec.Decode(&n); err2 != nil {
			return 0, false, fmt.Errorf("amount must be a number")
		}
		s = n.String()
	}
	minor, err := reminder.ParseAmount(s)
	if err != nil {
		return 0, false, err
	}
	return minor, true, nil
}
