import { SharedPoolAdapter } from 'tenshi/persistance/Adapters/SharedPoolAdapter';

/**
 * MariaDB adapter (IDatabaseAdapter): raw SQL and stored procedures on the pool of the single
 * DataSource, so the process never opens more than DB.CONNECTION_LIMIT connections.
 * (Before 2.0 it opened a second pool of 150 connections with the mariadb package.)
 */
export class MariaDbAdapter extends SharedPoolAdapter {

    private static instance: MariaDbAdapter;

    public static getInstance(): MariaDbAdapter {
        if (!MariaDbAdapter.instance) {
            MariaDbAdapter.instance = new MariaDbAdapter();
        }
        return MariaDbAdapter.instance;
    }
}
