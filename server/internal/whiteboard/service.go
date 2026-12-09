// Package whiteboard is the transitional, trusted Whiteboard domain boundary.
// It depends only on the standard library and its narrow repository contract.
// Authentication, module lifecycle and event audience remain host-owned.
package whiteboard

import "encoding/json"

type Element struct {
	ID        string `json:"id"`
	BoardID   string `json:"board_id"`
	Kind      string `json:"kind"`
	DataJSON  string `json:"data_json"`
	UpdatedBy string `json:"updated_by"`
	UpdatedAt int64  `json:"updated_at"`
}

type Repository interface {
	ListWhiteboardBoards() ([]string, error)
	ListWhiteboardElements(boardID string) ([]Element, error)
	UpsertWhiteboardElement(Element) error
	DeleteWhiteboardElement(id string) error
	ClearWhiteboard(boardID string) error
}

type Service struct {
	repo Repository
}

func NewService(repo Repository) Service {
	return Service{repo: repo}
}

func (s Service) Boards() ([]string, error) {
	return s.repo.ListWhiteboardBoards()
}

func (s Service) Elements(boardID string) ([]Element, error) {
	return s.repo.ListWhiteboardElements(boardID)
}

// These methods return a wire-compatible event only after the repository
// acknowledges the write. They do not send events or authorize callers.
// Inputs have already passed the trusted transport's validation and ACL.
func (s Service) Upsert(el Element) (map[string]any, error) {
	if err := s.repo.UpsertWhiteboardElement(el); err != nil {
		return nil, err
	}
	return map[string]any{
		"id": el.ID, "board_id": el.BoardID, "kind": el.Kind,
		"data": json.RawMessage(el.DataJSON), "element": json.RawMessage(el.DataJSON),
		"updated_by": el.UpdatedBy, "updated_at": el.UpdatedAt,
	}, nil
}

func (s Service) Delete(id, boardID, actorID string) (map[string]any, error) {
	if err := s.repo.DeleteWhiteboardElement(id); err != nil {
		return nil, err
	}
	return map[string]any{"id": id, "board_id": boardID, "from_user_id": actorID}, nil
}

func (s Service) Clear(boardID, actorID string) (map[string]any, error) {
	if err := s.repo.ClearWhiteboard(boardID); err != nil {
		return nil, err
	}
	return map[string]any{"board_id": boardID, "from_user_id": actorID}, nil
}
