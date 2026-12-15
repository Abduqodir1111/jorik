CREATE TABLE archive_entries(
  id TEXT NOT NULL, generation TEXT NOT NULL,
  name TEXT NOT NULL, folded TEXT NOT NULL,
  type TEXT NOT NULL, source TEXT NOT NULL,
  path TEXT NOT NULL, root TEXT NOT NULL, sharePath TEXT NOT NULL,
  UNIQUE(generation,id)
);
CREATE INDEX archive_entries_generation ON archive_entries(generation,type,source);
CREATE TABLE archive_index_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE VIRTUAL TABLE archive_entries_fts USING fts5(folded,content='archive_entries',content_rowid='rowid',tokenize='unicode61');
CREATE TRIGGER archive_search_insert AFTER INSERT ON archive_entries BEGIN
  INSERT INTO archive_entries_fts(rowid,folded) VALUES(new.rowid,new.folded);
END;
CREATE TRIGGER archive_search_delete AFTER DELETE ON archive_entries BEGIN
  INSERT INTO archive_entries_fts(archive_entries_fts,rowid,folded) VALUES('delete',old.rowid,old.folded);
END;
