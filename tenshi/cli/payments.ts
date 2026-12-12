/*
    CLI: the payments (npm run payments:stripe-domain <host>).
*/
//*************************************** */
//   npm run tenshi payments stripe-domain <host>   (node build/tenshi/cli/payments.js stripe-domain <host>)
//*************************************** */
// 2.1x. Registers a domain at Stripe (POST /v1/payment_method_domains) so the Payment Element and the Express Checkout Element show Apple Pay
// and Google Pay there: the domain of the web, and the custom domain of a company (a verified one is registered by itself). It reads the
// configuration like the server (TENSHI_ENV_FILE, .env and the TENSHI_* variables): Stripe must be on, with its secret key. No database.
// It never prints the key: only the domain and what Stripe answered for each wallet.
import '../aliases';

(async () => {
    const [command, host] = process.argv.slice(2);
    if (command !== 'stripe-domain' || !host || host.startsWith('--')) {
        throw new Error('Usage: npm run tenshi payments stripe-domain <host>   (the domain only: app.example.com)');
    }
    const { registerWalletDomain, stripeWalletsOn } = await import('@TenshiJS/payments/WalletDomains');
    const result = await registerWalletDomain(host);
    console.log(`Stripe registered ${result.domain} (${result.id ?? 'no id'}).`);
    console.log(`  Apple Pay:  ${result.applePay ?? 'not told'}`);
    console.log(`  Google Pay: ${result.googlePay ?? 'not told'}`);
    if (!stripeWalletsOn()) console.log('Note: PAYMENTS.PROVIDERS.STRIPE.WALLETS is false: the web does not offer the wallets until it is true.');
    console.log('The wallets show only over HTTPS, in a browser that has them (Safari with Apple Pay, Chrome with Google Pay).');
    process.exit(0);
})().catch((error: any) => {
    console.error(`\nIt failed: ${String(error?.message ?? error)}`);
    process.exit(1);
});
