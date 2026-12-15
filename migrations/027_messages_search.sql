CREATE VIRTUAL TABLE messages_fts USING fts5(text, tokenize='trigram');
INSERT INTO messages_fts(rowid,text) SELECT rowid,search_fold(text) FROM messages;
CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid,text) VALUES(new.rowid,search_fold(new.text));
END;
CREATE TRIGGER messages_search_update AFTER UPDATE OF text ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid=old.rowid;
  INSERT INTO messages_fts(rowid,text) VALUES(new.rowid,search_fold(new.text));
END;
CREATE TRIGGER messages_search_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid=old.rowid;
END;
