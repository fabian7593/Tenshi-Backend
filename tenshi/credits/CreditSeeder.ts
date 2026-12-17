import { DataSource } from "typeorm";

/**
 * The default rate of the models without a rate of their own ("*" / "*" in ai_credit_rates),
 * written once at the start while the module credits is loaded (it only adds what is missing: a
 * rate the admin changed stays). Sample values: 1 credit = about 4,000 input tokens or 800 output
 * tokens, for a model of about US$ 0.10 and 0.50 per million (the margins refuse a dearer one until it has its own rate); change them with PUT /ai_credit_rate/edit, or add a rate for each model.
 */
export async function seedCreditRates(dataSource: DataSource): Promise<void> {
    await dataSource.query("INSERT IGNORE INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES ('*', '*', 250, 1250)");
}
