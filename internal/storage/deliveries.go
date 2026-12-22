package storage

import (
	"context"
	"regexp"
	"time"

	"github.com/google/uuid"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo/options"
)

// Delivery is one attempt to send one notification over one channel. The log is
// append-only and exists so failures are visible rather than silent.
type Delivery struct {
	ID         uuid.UUID
	UserID     uuid.UUID
	ReminderID uuid.UUID
	Channel    string
	Kind       string
	Status     string
	Detail     string
	CreatedAt  time.Time
}

// DeliveryFilter controls the admin log query. Sort must be an allowed field.
type DeliveryFilter struct {
	Status, Channel, Kind, Search, Sort string
	From, To                            *time.Time
	Descending                          bool
	Page, Limit                         int64
}

// ListDeliveries returns a page and the number of matching attempts.
func (db *DB) ListDeliveries(ctx context.Context, f DeliveryFilter) ([]Delivery, int64, int64, error) {
	filter := bson.M{}
	if f.Status != "" {
		filter["status"] = f.Status
	}
	if f.Channel != "" {
		filter["channel"] = f.Channel
	}
	if f.Kind != "" {
		filter["kind"] = f.Kind
	}
	if f.From != nil || f.To != nil {
		bounds := bson.M{}
		if f.From != nil {
			bounds["$gte"] = *f.From
		}
		if f.To != nil {
			bounds["$lt"] = *f.To
		}
		filter["created_at"] = bounds
	}
	if f.Search != "" {
		re := primitive.Regex{Pattern: regexp.QuoteMeta(f.Search), Options: "i"}
		filter["$or"] = bson.A{bson.M{"detail": re}, bson.M{"channel": re}, bson.M{"kind": re}, bson.M{"status": re}}
	}
	total, err := db.collection("deliveries").CountDocuments(ctx, filter)
	if err != nil {
		return nil, 0, 0, err
	}
	if f.Limit <= 0 || f.Limit > 100 {
		f.Limit = 25
	}
	pages := (total + f.Limit - 1) / f.Limit
	if pages < 1 {
		pages = 1
	}
	if f.Page < 1 {
		f.Page = 1
	}
	if f.Page > pages {
		f.Page = pages
	}
	sortField := "created_at"
	switch f.Sort {
	case "channel", "kind", "status":
		sortField = f.Sort
	}
	direction := 1
	if f.Descending {
		direction = -1
	}
	cur, err := db.collection("deliveries").Find(ctx, filter, options.Find().
		SetSort(bson.D{{Key: sortField, Value: direction}, {Key: "_id", Value: direction}}).
		SetSkip((f.Page-1)*f.Limit).SetLimit(f.Limit))
	if err != nil {
		return nil, 0, 0, err
	}
	defer cur.Close(ctx)
	var docs []deliveryDoc
	if err := cur.All(ctx, &docs); err != nil {
		return nil, 0, 0, err
	}
	out := make([]Delivery, 0, len(docs))
	for _, doc := range docs {
		out = append(out, Delivery{ID: doc.ID, UserID: doc.UserID, ReminderID: doc.ReminderID,
			Channel: doc.Channel, Kind: doc.Kind, Status: doc.Status, Detail: doc.Detail, CreatedAt: doc.CreatedAt})
	}
	return out, total, f.Page, nil
}

const (
	DeliverySent   = "sent"
	DeliveryFailed = "failed"
)

type deliveryDoc struct {
	ID         uuid.UUID `bson:"_id"`
	UserID     uuid.UUID `bson:"user_id"`
	ReminderID uuid.UUID `bson:"reminder_id"`
	Channel    string    `bson:"channel"`
	Kind       string    `bson:"kind"`
	Status     string    `bson:"status"`
	Detail     string    `bson:"detail,omitempty"`
	CreatedAt  time.Time `bson:"created_at"`
}

// LogDelivery records an attempt. It never returns an error to the caller's
// critical path decision — sending already happened or already failed — but the
// error is surfaced so the scheduler can log it.
func (db *DB) LogDelivery(ctx context.Context, d Delivery) error {
	// Keep the stored detail bounded; SMTP and API errors can be verbose.
	const maxDetail = 500
	if len(d.Detail) > maxDetail {
		d.Detail = d.Detail[:maxDetail]
	}
	_, err := db.collection("deliveries").InsertOne(ctx, deliveryDoc{
		ID:         uuid.New(),
		UserID:     d.UserID,
		ReminderID: d.ReminderID,
		Channel:    d.Channel,
		Kind:       d.Kind,
		Status:     d.Status,
		Detail:     d.Detail,
		CreatedAt:  time.Now().UTC(),
	})
	return err
}

// RecentDeliveries powers the delivery log in the admin panel.
func (db *DB) RecentDeliveries(ctx context.Context, limit int64) ([]Delivery, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	cur, err := db.collection("deliveries").Find(ctx, bson.M{},
		options.Find().SetSort(bson.D{{Key: "created_at", Value: -1}}).SetLimit(limit))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)

	var out []Delivery
	for cur.Next(ctx) {
		var doc deliveryDoc
		if err := cur.Decode(&doc); err != nil {
			return nil, err
		}
		out = append(out, Delivery{
			ID:         doc.ID,
			UserID:     doc.UserID,
			ReminderID: doc.ReminderID,
			Channel:    doc.Channel,
			Kind:       doc.Kind,
			Status:     doc.Status,
			Detail:     doc.Detail,
			CreatedAt:  doc.CreatedAt,
		})
	}
	return out, cur.Err()
}

// CountDeliveries reports sent/failed totals for the admin stats row.
func (db *DB) CountDeliveries(ctx context.Context, status string) (int64, error) {
	return db.collection("deliveries").CountDocuments(ctx, bson.M{"status": status})
}
