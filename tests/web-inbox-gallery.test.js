import test from 'node:test';
import assert from 'node:assert/strict';
import { readGallery, saveGallery } from '../services/web-inbox-gallery.js';
import { ProductOptionError } from '../utils/product-options.js';

const photo = n => ({mime: 'image/jpeg', photo: Buffer.from([255,216,255,1,2,3,4,5,6,7,8,n])});
const file = n => ({mimetype: 'image/jpeg', buffer: photo(n).photo});

test('La galerie distingue l’absence de modification, la suppression et les nouvelles photos', () => {
  assert.equal(readGallery(undefined, []), undefined);
  assert.deepEqual(readGallery('[]', []), []);
  assert.deepEqual(readGallery('[1,null,0,null,4]', [file(8), file(9)]), [1,photo(8),0,photo(9),4]);
  assert.deepEqual(readGallery('[null,null,null,null,null]', [0,1,2,3,4].map(file)), [0,1,2,3,4].map(photo));
});

test('La galerie refuse les doublons, fichiers invalides, positions hors limites et plus de cinq photos', () => {
  for (const [order, files = []] of [
    ['[0,1,2,3,4,null]', [file(0)]], ['[2,2]'], ['[5]'], ['[-1]'], ['[0.2]'], ['["1"]'],
    ['[null]'], ['[null]', [{...file(0), mimetype: 'image/png'}]], ['[0]', [file(0)]],
    [undefined, [file(1)]], ['{}'], ['invalid']
  ]) assert.throws(() => readGallery(order, files), ProductOptionError);
});

test('Changer la couverture préserve les images déplacées et limite les écritures à la fiche choisie', async () => {
  const pictures = [0,1,2,3,4].map(photo);
  const db = {
    webInboxCard: {
      findUnique({where}) { assert.equal(where.productId, 11); return pictures[0]; },
      update({where, data}) { assert.equal(where.productId, 11); pictures[0] = data; }
    },
    webInboxCardPhoto: {
      findFirst({where}) { assert.equal(where.productId, 11); return pictures[where.position]; },
      upsert({where: {productId_position: key}, update}) {
        assert.equal(key.productId, 11);
        pictures[key.position] = update;
      },
      deleteMany({where}) { assert.equal(where.productId, 11); pictures.splice(Math.max(1, where.position.gte)); }
    }
  };
  await saveGallery(db, 11, [2, photo(7), 0, 3]);
  assert.deepEqual(pictures, [2,7,0,3].map(photo));
  await assert.rejects(saveGallery(db, 11, [1, 4]), ProductOptionError);
  assert.deepEqual(pictures, [2,7,0,3].map(photo));
  await saveGallery(db, 11, []);
  assert.deepEqual(pictures, [{photo: null, mime: null}]);
  await assert.rejects(saveGallery(db, 11, [0]), ProductOptionError);
});
