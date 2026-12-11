// Read one bounded request. Errors carry no user data.
package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"fishing.academy/keysinterest"
)

func main() {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, keysinterest.MaxBytes+1))
	if err != nil {
		os.Exit(1)
	}
	plan, err := keysinterest.Prepare(raw)
	if errors.Is(err, keysinterest.ErrClosed) {
		os.Exit(3)
	}
	if err != nil {
		os.Exit(2)
	}
	if json.NewEncoder(os.Stdout).Encode(plan) != nil {
		os.Exit(1)
	}
}
