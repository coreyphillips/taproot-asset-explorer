# Taproot Atlas

A read-only Taproot Asset explorer for Bitcoin mainnet. Browse confirmed mints by genesis block, search by name, asset ID or group key, and open a permanent link to an asset's issuance details.

[Open the explorer](https://coreyphillips.github.io/taproot-asset-explorer/)

## Using the explorer

- Press `/` to search. Names and hexadecimal identifiers accept partial matches. The type filter narrows results to fungible assets or collectibles.
- Open a row to see its asset ID, mint time in UTC, genesis block, supply, decimal precision and Bitcoin outpoints. A grouped asset also shows its group key and separate anchor and group supplies.
- The detail page reads the selected asset's public issuance proof for its description, ticker, issuer, collection, display name and website when provided. Open **Metadata details** to inspect the format or copy the metadata hash. [See the Beignet mint](https://coreyphillips.github.io/taproot-asset-explorer/#asset/f01aa361aca47446119fee601516e662bedc491152d5b3128ec68c41f4ddae70).
- Issuer artwork appears beside the asset name once it loads. Atlas can display embedded images, HTTPS image links and IPFS artwork through a public gateway. The asset's patterned icon stays visible when artwork is missing or fails to load. [See an embedded issuer logo](https://coreyphillips.github.io/taproot-asset-explorer/#asset/9d06761d134d9ff026939de9eb1160d287a37ed03173f1d5f45e0b353f5db358).
- Copy an identifier from its detail page or follow an outpoint to the Bitcoin transaction on mempool.space. Search results, filters, pages and individual assets can all be bookmarked.

## Coverage and freshness

Atlas reads from the public Lightning Labs mainnet Universe. It covers confirmed assets published to that server. The Universe represents each group with its anchor asset, so a group's displayed genesis date belongs to its anchor. Later issuances within the same group can change its supply without creating a new row. The supply column shows the reported group supply when a group key is present. Amounts retain their original integer precision.

Opening the explorer or choosing **Refresh** checks the newest records against the live Universe. A small saved feed loads alongside that request. The full local-search index loads on search, filtering or pagination. Recently fetched live records are merged into the index by asset ID. The interface displays the timestamps for the feed and index. Asset details can also use the saved record if the Universe is slow or unavailable.

Issuer metadata is optional. Atlas reads plain text, JSON fields and collectible CBOR envelopes with a nested metadata map. For grouped assets it looks for the anchor's exact asset ID. Some large groups require more proof lookups than the page attempts, in which case the detail page reports that metadata is unavailable. Issuance details stay visible during a lookup or retry. [Taproot Assets metadata guide](https://docs.lightning.engineering/lightning-network-tools/taproot-assets/asset-metadata).

GitHub Actions rebuilds the catalog daily at 04:27 UTC, on pushes to `main`, and on manual dispatch. A successful build deploys the site and snapshot together. Generated data stays out of Git history.

[Universe API documentation](https://lightning.engineering/api-docs/api/taproot-assets/universe/query-asset-stats/)

## Run locally

With Node.js 22 or newer installed, run these commands from the checkout. No package installation, node credentials or API keys are required.

```sh
npm test
npm run build
npm run preview
```

Open [the local explorer](http://127.0.0.1:4173/). The full build downloads the paginated public catalog and can take several minutes on a cold Universe cache. Subsequent UI edits can be previewed with `npm start`, which serves the source files and the previously built catalog. To use a different port, run `npm start -- --port 4180`.

For a quick live-feed-only preview, use `npm start` before building. Full search and saved records require the catalog produced by `npm run build`.

## Hosting

Serve the contents of `dist/` from any static HTTP host. Hash-based links work under a repository subpath. For a fork on GitHub Pages, select **GitHub Actions** as the publishing source and run the **Check and publish explorer** workflow.
