import { SharedPoolAdapter } from 'tenshi/persistance/Adapters/SharedPoolAdapter';

/** PostgreSQL adapter (IDatabaseAdapter): SQL of Tenshi on the pool of the single DataSource, where it is translated. */
export class PostgresAdapter extends SharedPoolAdapter {

    private static instance: PostgresAdapter;

    public static getInstance(): PostgresAdapter {
        if (!PostgresAdapter.instance) {
            PostgresAdapter.instance = new PostgresAdapter();
        }
        return PostgresAdapter.instance;
    }
}
