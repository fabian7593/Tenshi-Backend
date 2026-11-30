import { SharedPoolAdapter } from 'tenshi/persistance/Adapters/SharedPoolAdapter';

/**
 * MySQL adapter (IDatabaseAdapter): raw SQL and stored procedures on the pool of the single
 * DataSource, so the process never opens more than DB.CONNECTION_LIMIT connections.
 */
export class MySQLAdapter extends SharedPoolAdapter {

    private static instance: MySQLAdapter;

    public static getInstance(): MySQLAdapter {
        if (!MySQLAdapter.instance) {
            MySQLAdapter.instance = new MySQLAdapter();
        }
        return MySQLAdapter.instance;
    }
}
