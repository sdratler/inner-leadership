package keysinterest

import (
	"errors"
	"strings"
	"testing"
)

const sample = `{"operationId":"10000000-0000-4000-8000-000000000001","product":"keys_sunday","locale":"en","adultEmail":" Parent+keys@Example.Invalid ","consent":{"reply":true,"version":"interest-reply-v1"}}`

func TestOnlyFreeGeneralInterestCanBePrepared(t *testing.T) {
	plan, err := Prepare([]byte(sample))
	if err != nil || plan.Target != "general" || plan.Campaign != "jlfa-keys-sunday-interest" || plan.Receipt != (Receipt{Saved: true, Access: "pending"}) {
		t.Fatalf("unexpected admission plan: %v", err)
	}
	for _, field := range []string{"receipt", "target", "campaign"} {
		injected := strings.Replace(sample, `"locale":`, `"`+field+`":"other","locale":`, 1)
		if _, err := Prepare([]byte(injected)); !errors.Is(err, ErrInvalid) {
			t.Errorf("accepted client %s", field)
		}
	}
}

func TestNormalize(t *testing.T) {
	for _, locale := range []string{"en", "he"} {
		inquiry, err := Parse([]byte(strings.Replace(sample, `"en"`, `"`+locale+`"`, 1)))
		if err != nil || inquiry.AdultEmail != "parent+keys@example.invalid" || inquiry.Locale != locale || inquiry.PickupArea != "" {
			t.Fatalf("invalid general inquiry result: %v", err)
		}
	}
	for _, area := range []string{"boca", "hollywood", "north_miami_beach", "miami_beach"} {
		inquiry, err := Parse([]byte(strings.Replace(sample, `"locale"`, `"pickupArea":"`+area+`","locale"`, 1)))
		if err != nil || inquiry.PickupArea != area {
			t.Errorf("valid pickup %s failed", area)
		}
	}
}

func TestRejected(t *testing.T) {
	for _, tc := range []struct{ name, old, replacement string }{
		{"unknown product", "keys_sunday", "sleepaway"},
		{"stale consent", "interest-reply-v1", "prior"},
		{"consent absent", `"reply":true,`, ""},
		{"invalid consent", "true", "false"},
		{"duplicate consent", "true", `false,"reply":true`},
		{"unknown nested field", "true", `true,"marketing":true`},
		{"wrong case", "adultEmail", "AdultEmail"},
		{"duplicate product", `"keys_sunday"`, `"camp","product":"keys_sunday"`},
		{"identity injection", `"en"`, `"en","accountId":"123"`},
		{"child data", `"en"`, `"en","child":{"age":12}`},
		{"arbitrary pickup", `"en"`, `"en","pickupArea":"other"`},
		{"empty pickup", `"en"`, `"en","pickupArea":""`},
		{"null pickup", `"en"`, `"en","pickupArea":null`},
		{"invalid UUID", "10000000", "x"},
		{"malformed email", "Parent+keys@Example.Invalid", "no at"},
		{"display name", "Parent+keys@Example.Invalid", "Parent <me@example.invalid>"},
		{"invalid domain", "Parent+keys@Example.Invalid", "me@-invalid.example"},
		{"unpaired departure", `"en"`, `"en","departureRevision":1`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse([]byte(strings.Replace(sample, tc.old, tc.replacement, 1)))
			if !errors.Is(err, ErrInvalid) {
				t.Errorf("expected invalid, got %v", err)
			}
		})
	}
	for _, raw := range []string{sample + sample, sample + strings.Repeat(" ", MaxBytes), "", string([]byte{255})} {
		if _, err := Parse([]byte(raw)); !errors.Is(err, ErrInvalid) {
			t.Error("invalid wire representation was accepted")
		}
	}
}

func TestClosedDateCannotBecomeGeneralInterest(t *testing.T) {
	raw := strings.Replace(sample, `"locale"`, `"departureId":"10000000-0000-4000-8000-000000000002","departureRevision":1,"locale"`, 1)
	if _, err := Parse([]byte(raw)); !errors.Is(err, ErrClosed) {
		t.Fatalf("got %v", err)
	}
}
