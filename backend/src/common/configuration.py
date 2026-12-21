from configparser import ConfigParser
import os.path
from psycopg2 import connect, DatabaseError
from psycopg2.pool import ThreadedConnectionPool
from psycopg2.extensions import (
    TRANSACTION_STATUS_ACTIVE,
    TRANSACTION_STATUS_IDLE,
    TRANSACTION_STATUS_INERROR,
    TRANSACTION_STATUS_INTRANS,
    TRANSACTION_STATUS_UNKNOWN,
    connection,
)
from contextlib import contextmanager


def _get_transaction_status(con):
    """Return psycopg2 transaction status integer if available, else None."""
    get_tx_status = getattr(con, "get_transaction_status", None)
    if callable(get_tx_status):
        try:
            status = get_tx_status()
            if isinstance(status, int) and not isinstance(status, bool):
                return status
        except BaseException:
            return TRANSACTION_STATUS_UNKNOWN
    info = getattr(con, "info", None)
    status = getattr(info, "transaction_status", None)
    if isinstance(status, int) and not isinstance(status, bool):
        return status
    return None


def _is_connection_closed(con) -> bool:
    closed_state = getattr(con, "closed", 0)
    return isinstance(closed_state, int) and not isinstance(closed_state, bool) and closed_state != 0

class PostgresDB:
    def __init__(self):
        self.app = None
        self.pool = None

    def init_app(self, app):
        self.app = app
        self.connect()

    def connect(self):
        params = configDb(filename=os.environ['DB_CONFIG'])
        self.pool = ThreadedConnectionPool(**params, minconn=os.environ["DB_minconn"], maxconn=os.environ["DB_maxconn"])
        return self.pool

    @contextmanager
    def get_cursor(self):
        with self.get_connection() as con:
            cur = con.cursor()
            exc_occurred = False
            try:
                yield cur
            except BaseException:
                exc_occurred = True
                raise
            finally:
                try:
                    cur.close()
                except Exception:
                    if not exc_occurred:
                        raise

    @contextmanager
    def get_connection(self):
        if self.pool is None:
            self.connect()
        con: connection = self.pool.getconn()
        rollback_failed = False
        unsafe_connection = False
        exc_handled = False
        try:
            yield con
            con.commit()
        except BaseException as exc:
            exc_handled = True
            is_closed = _is_connection_closed(con)
            tx_status = _get_transaction_status(con)

            if tx_status in (TRANSACTION_STATUS_ACTIVE, TRANSACTION_STATUS_UNKNOWN):
                unsafe_connection = True
            elif not isinstance(exc, Exception) and tx_status is None:
                unsafe_connection = True

            if not is_closed and (
                tx_status is None
                or tx_status in (
                    TRANSACTION_STATUS_ACTIVE,
                    TRANSACTION_STATUS_INTRANS,
                    TRANSACTION_STATUS_INERROR,
                )
            ):
                try:
                    con.rollback()
                except BaseException:
                    rollback_failed = True
                else:
                    post_tx_status = _get_transaction_status(con)
                    if post_tx_status is not None and post_tx_status != TRANSACTION_STATUS_IDLE:
                        unsafe_connection = True
            raise
        finally:
            is_closed = _is_connection_closed(con)
            if not exc_handled and not is_closed and not rollback_failed and not unsafe_connection:
                post_tx_status = _get_transaction_status(con)
                if post_tx_status in (TRANSACTION_STATUS_INTRANS, TRANSACTION_STATUS_INERROR):
                    try:
                        con.rollback()
                    except BaseException:
                        rollback_failed = True
                    else:
                        final_tx_status = _get_transaction_status(con)
                        if final_tx_status != TRANSACTION_STATUS_IDLE:
                            unsafe_connection = True
                elif post_tx_status in (TRANSACTION_STATUS_ACTIVE, TRANSACTION_STATUS_UNKNOWN):
                    unsafe_connection = True

            if rollback_failed or is_closed or unsafe_connection:
                self.pool.putconn(con, close=True)
            else:
                self.pool.putconn(con)

def configDb(filename='database.prod.ini', section='postgresql'):
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    file_path = os.path.join(BASE_DIR, filename)

    # create a parser
    parser = ConfigParser(interpolation=None)
    # read config file
    parser.read(file_path)
    
    # get section, default to postgresql
    db = {}
    if parser.has_section(section):
        params = parser.items(section)
        for param in params:
            db[param[0]] = param[1]
    else:
        raise Exception('Section {0} not found in the {1} file'.format(section, filename))

    return db


def open_db_conn():
    try:
        params = configDb(filename=os.environ['DB_CONFIG'])
        conn = connect(**params)
        return conn

    except (Exception, DatabaseError) as error:
        print(error)
        return None


def close_db_conn(conn):
    if conn is not None:
        conn.close()

pgdb = PostgresDB()