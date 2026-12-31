import { call, newProduct, ok, signIn, start, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsProduct from '../modules/oms/models/OmsProduct.js';

before(start);
after(stop);

test('favourites are marked by those who manage products and come first for everybody', async () => {
    const admin = await signIn('admin');
    const taker = await signIn('order_manager');
    const plain = await newProduct(admin.token);
    const often = await newProduct(admin.token);
    const born = await newProduct(admin.token, { is_favourite: true });
    // Saved before the field existed.
    await OmsProduct.collection.updateOne({ sku: plain.sku }, { $unset: { is_favourite: '' } });
    const list = async (query: string) => (await ok('GET', `/products?limit=100&${query}`, taker.token)).items as any[];

    assert.equal(often.is_favourite, false);
    assert.equal(born.is_favourite, true);
    assert.equal((await call('PATCH', `/products/${often._id}`, taker.token, { is_favourite: true })).status, 403);
    const marked = await ok('PATCH', `/products/${often._id}`, admin.token, { is_favourite: true });
    assert.deepEqual([marked.is_favourite, marked.name, marked.default_price, marked.is_active], [true, often.name, 799, true]);

    assert.deepEqual((await list('favourite=true')).map((p) => p._id).sort(), [often._id, born._id].sort());
    assert.deepEqual((await list('favourite=false')).map((p) => [p._id, p.is_favourite]), [[plain._id, false]]);
    assert.deepEqual((await list('sort=-favourite')).map((p) => p.is_favourite), [true, true, false]);

    await ok('PATCH', `/products/${often._id}`, admin.token, { is_favourite: false });
    assert.equal((await list('favourite=true')).length, 1);
    assert.equal((await call('PATCH', `/products/${often._id}`, admin.token, { is_favourite: 'maybe' })).status, 422);
});
