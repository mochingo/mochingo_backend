/**
 * Card Studio migration (safe to run more than once).
 *
 *   npx tsx src/scripts/migrate-card-studio.ts --dry-run   # show what would change, change nothing
 *   npx tsx src/scripts/migrate-card-studio.ts             # apply
 *
 * It (1) adds any missing template rows, keeping prices and switches an admin already set, (2) marks cards that
 * have no template as "classic" (the app already treats them that way, this just makes queries simple), and
 * (3) builds the indexes the new collections need. It never deletes or rewrites customer data, tokens or URLs.
 *
 * Point MONGODB_URI at a development database first, check the numbers, and only then run it on production.
 */
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import CardProfile from '../models/CardProfile.js';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';
import CardSubscriptionEvent from '../models/CardSubscriptionEvent.js';
import { CardOrderCounter, CardTemplateOrder, CardTemplatePayment } from '../models/CardTemplateOrder.js';
import { CARD_TEMPLATES } from '../config/card-studio.config.js';
import { ensureTemplatesSeeded } from '../services/card-subscription.service.js';

const dryRun = process.argv.includes('--dry-run');

async function main() {
    await mongoose.connect(env.mongoUri);
    const db = mongoose.connection;
    console.log(`Database: ${db.host}:${db.port}/${db.name}  ${dryRun ? '(DRY RUN, nothing will be changed)' : ''}`);

    const [templatesHave, cardsTotal, cardsMissing] = await Promise.all([
        CardTemplate.countDocuments(),
        CardProfile.countDocuments(),
        CardProfile.countDocuments({ template_key: { $exists: false } }),
    ]);
    console.log(`Templates in database: ${templatesHave} of ${CARD_TEMPLATES.length}`);
    console.log(`Cards: ${cardsTotal} total, ${cardsMissing} without a template (will be set to classic)`);

    if (dryRun) {
        console.log('Dry run finished. Run again without --dry-run to apply.');
        return;
    }

    await ensureTemplatesSeeded();
    const filled = await CardProfile.updateMany(
        { template_key: { $exists: false } },
        { $set: { template_key: 'classic' } },
        { timestamps: false }
    );
    for (const model of [CardTemplate, CardTemplateSubscription, CardSubscriptionEvent, CardTemplateOrder, CardTemplatePayment, CardOrderCounter, CardProfile]) {
        await model.syncIndexes();
    }
    console.log(`Templates now: ${await CardTemplate.countDocuments()}. Cards updated: ${filled.modifiedCount}. Indexes ready.`);
}

main()
    .catch((error) => {
        console.error('Migration failed:', error);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
