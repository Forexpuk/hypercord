package whiteboard

import "database/sql"

// SQLiteRepository adapts the existing host-owned database. Only trusted
// composition supplies the DB; the service sees the Repository interface,
// not a raw connection. Schema migration remains in the host for now.
type SQLiteRepository struct {
	db *sql.DB
}

func NewSQLiteRepository(db *sql.DB) SQLiteRepository {
	return SQLiteRepository{db: db}
}

var _ Repository = SQLiteRepository{}

func (r SQLiteRepository) ListWhiteboardBoards() ([]string, error) {
	rows, err := r.db.Query(`SELECT DISTINCT board_id FROM whiteboard_elements ORDER BY board_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{"default": true}
	out := []string{"default"}
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err == nil && b != "" && !seen[b] {
			seen[b] = true
			out = append(out, b)
		}
	}
	return out, rows.Err()
}

func (r SQLiteRepository) ListWhiteboardElements(boardID string) ([]Element, error) {
	if boardID == "" {
		boardID = "default"
	}
	rows, err := r.db.Query(`SELECT id, board_id, kind, data_json, updated_by, updated_at FROM whiteboard_elements WHERE board_id = ? ORDER BY updated_at ASC`, boardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Element, 0)
	for rows.Next() {
		var el Element
		if err := rows.Scan(&el.ID, &el.BoardID, &el.Kind, &el.DataJSON, &el.UpdatedBy, &el.UpdatedAt); err == nil {
			out = append(out, el)
		}
	}
	return out, rows.Err()
}

func (r SQLiteRepository) UpsertWhiteboardElement(el Element) error {
	if el.BoardID == "" {
		el.BoardID = "default"
	}
	_, err := r.db.Exec(
		`INSERT INTO whiteboard_elements (id, board_id, kind, data_json, updated_by, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET board_id = excluded.board_id, kind = excluded.kind, data_json = excluded.data_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
		el.ID, el.BoardID, el.Kind, el.DataJSON, el.UpdatedBy, el.UpdatedAt,
	)
	return err
}

func (r SQLiteRepository) DeleteWhiteboardElement(id string) error {
	_, err := r.db.Exec(`DELETE FROM whiteboard_elements WHERE id = ?`, id)
	return err
}

func (r SQLiteRepository) ClearWhiteboard(boardID string) error {
	if boardID == "" {
		boardID = "default"
	}
	_, err := r.db.Exec(`DELETE FROM whiteboard_elements WHERE board_id = ?`, boardID)
	return err
}
