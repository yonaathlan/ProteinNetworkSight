import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
PROTEIN_DRUGS_DIR = REPO_ROOT / "DB" / "Schemas_new" / "items" / "protein_drugs"
CONFIG_SQL_PATH = PROTEIN_DRUGS_DIR / "config.sql"
INDEXES_SQL_PATH = PROTEIN_DRUGS_DIR / "indexes.sql"

EXPECTED_INDEX_STMT = (
    "CREATE INDEX idx_protein_drugs_protein_id ON items.protein_drugs(protein_id);"
)


def test_protein_drugs_indexes_sql_defines_protein_id_index():
    """Verify items/protein_drugs/indexes.sql defines the non-concurrent protein_id index."""
    assert CONFIG_SQL_PATH.is_file(), f"Missing schema file: {CONFIG_SQL_PATH}"
    assert INDEXES_SQL_PATH.is_file(), f"Missing indexes file: {INDEXES_SQL_PATH}"

    config_sql = CONFIG_SQL_PATH.read_text(encoding="utf-8")
    indexes_sql = INDEXES_SQL_PATH.read_text(encoding="utf-8")

    assert indexes_sql.strip(), (
        "indexes.sql must not be empty (psycopg2 raises ProgrammingError on empty queries)."
    )
    assert EXPECTED_INDEX_STMT in indexes_sql
    assert "CONCURRENTLY" not in indexes_sql.upper()

    table_match = re.search(
        r"CREATE\s+TABLE\s+items\.protein_drugs\s*\((.*?)\);",
        config_sql,
        flags=re.IGNORECASE | re.DOTALL,
    )
    assert table_match is not None, "Expected CREATE TABLE items.protein_drugs (...) in config.sql"
    columns_block = table_match.group(1)
    assert re.search(r"\bprotein_id\b", columns_block), (
        "Expected column 'protein_id' to be declared on items.protein_drugs"
    )


def test_protein_drugs_ddl_executes_cleanly_in_sqlite():
    """Validate config.sql and indexes.sql syntax and index metadata in SQLite."""
    config_sql = CONFIG_SQL_PATH.read_text(encoding="utf-8").replace("items.", "")
    indexes_sql = INDEXES_SQL_PATH.read_text(encoding="utf-8").replace("items.", "")

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript(config_sql)
        conn.executescript(indexes_sql)

        index_list = conn.execute("PRAGMA index_list('protein_drugs')").fetchall()
        index_names = {row[1] for row in index_list}
        assert "idx_protein_drugs_protein_id" in index_names

        index_info = conn.execute(
            "PRAGMA index_info('idx_protein_drugs_protein_id')"
        ).fetchall()
        indexed_columns = [row[2] for row in index_info]
        assert indexed_columns == ["protein_id"]
    finally:
        conn.close()
