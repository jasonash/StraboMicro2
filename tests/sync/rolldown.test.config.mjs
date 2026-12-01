// Bundles the TypeScript tests that import through the @ alias for Node: npm run test:undo-history, test:geometry-preview, test:composite-refresh, test:sync-chip, test:member-cleanup, test:move-micrograph, test:permissions, test:activity-feed, test:parked-review, test:presence, test:remote-rows, test:new-spot, test:parent-area, test:parent-spots, test:store-indexes, test:decision-text, test:saved-grain-analyses, test:svg-context, test:mineral-color
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const bundle = (name, dir = 'tests/sync') => ({
  input: path.join(root, `${dir}/${name}.test.ts`),
  platform: 'node',
  resolve: { alias: { '@': path.join(root, 'src') } },
  output: { file: path.join(root, `node_modules/.cache/sync-tests/${name}.test.mjs`), format: 'esm' },
});

export default [bundle('undoHistory'), bundle('geometryPreview'), bundle('compositeRefresh'), bundle('syncChipState'), bundle('memberCleanup'), bundle('moveMicrograph'), bundle('permissions'), bundle('activityFeed'), bundle('parkedReview'), bundle('presence'), bundle('remoteProjectRow'), bundle('syncDecisionText'), bundle('newSpot', 'tests'), bundle('presetLibrary', 'tests'), bundle('parentArea', 'tests'), bundle('finishImporting', 'tests'), bundle('parentSpots', 'tests'), bundle('grainFrames', 'tests'), bundle('savedGrainAnalyses', 'tests'), bundle('svgContext', 'tests'), bundle('mineralColor', 'tests'), { ...bundle('spotGeometryType', 'tests'), transform: { define: { 'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"test"}' } } }, { ...bundle('storeIndexes', 'tests'), transform: { define: { 'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"test"}' } } }];
