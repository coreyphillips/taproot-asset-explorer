import { interpretIssuerData } from './issuer.js';

const universe = 'https://universe.lightning.finance/v1/taproot-assets/universe';
const proofType = 'id.proof_type=PROOF_TYPE_ISSUANCE';
const hashPattern = /^[0-9a-f]{64}$/i;
const metadataLimit = 1024 * 1024;

async function readJson(url, limit, signal) {
  const response = await fetch(url, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('The issuance proof service returned HTTP ' + response.status + '.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The issuance proof service returned an empty response.');
  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error('The issuance proof response exceeds the size limit.');
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

function fromProof(proof, id) {
  const genesis = proof?.asset_leaf?.asset?.asset_genesis;
  if (genesis?.asset_id?.toLowerCase() !== id) return undefined;
  const hash = genesis.meta_hash?.toLowerCase();
  if (!hashPattern.test(hash)) throw new Error('Invalid metadata commitment.');
  const reveal = proof.issuance_data?.meta_reveal;
  if (!reveal && /^0{64}$/.test(hash)) return null;
  if (reveal?.meta_hash?.toLowerCase() !== hash) {
    throw new Error('The matching issuer metadata reveal is unavailable.');
  }
  let format;
  if (reveal.type === 'META_TYPE_OPAQUE') format = 'opaque';
  else if (reveal.type === 'META_TYPE_JSON') format = 'json';
  else throw new Error('Unrecognized issuer metadata format.');
  const hex = reveal.data;
  if (typeof hex !== 'string' || hex.length > 2 * metadataLimit ||
      hex.length % 2 || !/^[a-f0-9]*$/i.test(hex)) {
    throw new Error('Invalid metadata payload.');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return { ...interpretIssuerData(bytes, format), hash, format };
}

async function lookup(path, asset, grouped, signal) {
  // A group can contain thousands of issuances. Read lightweight keys first,
  // then request a bounded number of individual proofs, oldest keys first.
  const params = proofType + '&direction=SORT_DIRECTION_ASC&limit=' + (grouped ? 32 : 1);
  const keys = await readJson(universe + '/keys/' + path + '?' + params, 64 * 1024, signal);
  if (keys === null) return undefined;
  const candidates = keys.entries?.length ? keys.entries.map(entry => entry.asset_key) : keys.asset_keys ?? keys.entries;
  if (!Array.isArray(candidates)) throw new Error('Invalid issuance key response.');
  const keyAddress = key => key.op_str ?? (key.op && key.op.hash_str + ':' + key.op.index);
  if (grouped && asset.anchorPoint) {
    candidates.sort((a, b) => Number(keyAddress(b) === asset.anchorPoint) - Number(keyAddress(a) === asset.anchorPoint));
  }
  for (const key of candidates.slice(0, grouped ? 4 : 1)) {
    const outpoint = /^([0-9a-f]{64}):(\d{1,10})$/i.exec(keyAddress(key));
    const scriptKey = key.script_key_str ?? key.script_key_bytes;
    if (!outpoint || Number(outpoint[2]) > 0xffffffff || !hashPattern.test(scriptKey)) {
      throw new Error('Invalid issuance proof key.');
    }
    const address = path + '/' + outpoint[1] + '/' + outpoint[2] + '/' + scriptKey;
    // QueryProof includes the encoded proof alongside the structured reveal.
    const proof = await readJson(universe + '/proofs/' + address + '?' + proofType, 8 * metadataLimit, signal);
    const metadata = fromProof(proof, asset.id);
    if (metadata !== undefined) return metadata;
  }
  return undefined;
}

export async function getAssetMetadata(asset, { signal } = {}) {
  if (!asset || !hashPattern.test(asset.id)) throw new Error('Invalid asset ID.');
  const id = asset.id.toLowerCase();
  const timeout = AbortSignal.timeout(18000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const target = { id, anchorPoint: asset.anchorPoint };
  const metadata = await lookup('asset-id/' + id, target, false, deadline);
  if (metadata !== undefined) return metadata;
  if (/^(?:0[23])?[0-9a-f]{64}$/i.test(asset.groupKey)) {
    const grouped = await lookup('group-key/' + asset.groupKey.toLowerCase(), target, true, deadline);
    if (grouped !== undefined) return grouped;
  }
  throw new Error('No matching issuance proof was available for this asset.');
}
