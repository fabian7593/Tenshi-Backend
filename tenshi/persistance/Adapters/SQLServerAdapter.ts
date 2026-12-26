import { SharedPoolAdapter } from 'tenshi/persistance/Adapters/SharedPoolAdapter';

/** SQL Server adapter (IDatabaseAdapter): SQL of Tenshi on the pool of the single DataSource, where it is translated. */
export class SqlServerAdapter extends SharedPoolAdapter {

    private static instance: SqlServerAdapter;

    public static getInstance(): SqlServerAdapter {
        if (!SqlServerAdapter.instance) {
            SqlServerAdapter.instance = new SqlServerAdapter();
        }
        return SqlServerAdapter.instance;
    }
}
