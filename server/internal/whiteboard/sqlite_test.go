package whiteboard

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"

	_ "modernc.org/sqlite"
)

// A standalone SQLite repository test: no Core Store, schema initializer,
// auth, Hub or transport is available to this adapter.
func TestSQLiteRepositoryExistingRowsAndReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "board.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`CREATE TABLE whiteboard_elements (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, data_json TEXT NOT NULL,
 updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
 board_id TEXT NOT NULL DEFAULT 'default'
 );
 INSERT INTO whiteboard_elements (id,kind,data_json,updated_by,updated_at)
 VALUES ('old','rect','{"n":9007199254740993}','original',10);
 CREATE TABLE unrelated (value TEXT);
 INSERT INTO unrelated VALUES ('unchanged');`); err != nil {
		t.Fatal(err)
	}
	repo := NewSQLiteRepository(db)
	service := NewService(repo)
	old := Element{ID: "old", BoardID: "default", Kind: "rect", DataJSON: `{"n":9007199254740993}`, UpdatedBy: "original", UpdatedAt: 10}
	items, err := service.Elements("")
	if err != nil || !reflect.DeepEqual(items, []Element{old}) {
		t.Fatalf("legacy read changed: %v", err)
	}
	for _, el := range []Element{
		{ID: "later", BoardID: "z", Kind: "rect", DataJSON: "{}", UpdatedBy: "actor", UpdatedAt: 20},
		{ID: "earlier", BoardID: "z", Kind: "text", DataJSON: `{"text":"fixture"}`, UpdatedBy: "actor", UpdatedAt: 15},
		{ID: "other", BoardID: "a", Kind: "rect", DataJSON: "{}", UpdatedBy: "actor", UpdatedAt: 13},
	} {
		if event, err := service.Upsert(el); err != nil || event["id"] != el.ID {
			t.Fatalf("upsert failed: %v", err)
		}
	}
	boards, err := service.Boards()
	if err != nil || !reflect.DeepEqual(boards, []string{"default", "a", "z"}) {
		t.Fatal("board listing changed")
	}
	items, err = service.Elements("z")
	if err != nil || len(items) != 2 || items[0].ID != "earlier" || items[1].ID != "later" {
		t.Fatal("ordering changed")
	}
	// Existing global ID upsert semantics remain unchanged.
	old.BoardID = "z"
	old.UpdatedAt = 21
	if _, err := service.Upsert(old); err != nil {
		t.Fatal(err)
	}
	items, err = service.Elements("default")
	if err != nil || items == nil || len(items) != 0 {
		t.Fatal("empty board representation changed")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	service = NewService(NewSQLiteRepository(db))
	items, err = service.Elements("z")
	if err != nil || len(items) != 3 || items[2] != old {
		t.Fatal("reopen lost existing row or exact JSON")
	}
	if _, err := service.Delete("earlier", "z", "actor"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Clear("z", "actor"); err != nil {
		t.Fatal(err)
	}
	items, err = service.Elements("a")
	if err != nil || len(items) != 1 || items[0].ID != "other" {
		t.Fatal("clear changed another board")
	}
	var value string
	if err := db.QueryRow("SELECT value FROM unrelated").Scan(&value); err != nil || value != "unchanged" {
		t.Fatal("unrelated table changed")
	}
	if _, err := db.Exec("DROP TABLE whiteboard_elements"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Boards(); err == nil {
		t.Fatal("read failure lost")
	}
	if event, err := service.Upsert(old); err == nil || event != nil {
		t.Fatal("failed upsert emitted event")
	}
	if event, err := service.Delete("old", "z", "actor"); err == nil || event != nil {
		t.Fatal("failed delete emitted event")
	}
	if event, err := service.Clear("z", "actor"); err == nil || event != nil {
		t.Fatal("failed clear emitted event")
	}
}
