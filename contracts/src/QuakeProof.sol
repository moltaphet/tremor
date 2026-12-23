// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Primus attestation layout, field for field. `reponseResolve` is Primus's own spelling.
struct AttNetworkRequest {
    string url;
    string header;
    string method;
    string body;
}

struct AttNetworkResponseResolve {
    string keyName;
    string parseType;
    string parsePath;
}

struct Attestor {
    address attestorAddr;
    string url;
}

struct Attestation {
    address recipient;
    AttNetworkRequest request;
    AttNetworkResponseResolve[] reponseResolve;
    string data;
    string attConditions;
    uint64 timestamp; // milliseconds
    string additionParams;
    Attestor[] attestors;
    bytes[] signatures;
}

/// Checks Primus attestations of one public read: how many reviewed earthquakes the U.S. Geological
/// Survey lists inside a circle, at or above a magnitude, between two UTC dates.
///
///   GET https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&eventtype=earthquake
///       &reviewstatus=reviewed&starttime=2026-12-24&endtime=2026-12-31
///       &latitude=35.68&longitude=139.65&maxradiuskm=300&minmagnitude=5.0
///   -> {"count":3,"maxAllowed":20000}
///
/// USGS does the geography. The contract writes the URL itself from the question it is asking, so a
/// proof can only ever be the answer to that exact question.
///
/// The signed hash packs its fields with no separators, so every field is pinned exactly:
/// otherwise bytes could move from one field into the next and still hash the same.
library QuakeProof {
    error SignatureCount();
    error BadSignature();
    error WrongAttestor();
    error WrongRequest();
    error WrongResolves();
    error WrongConditions();
    error WrongParams();
    error BadData();

    string internal constant BASE =
        "https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&eventtype=earthquake&reviewstatus=reviewed";
    string internal constant PARAMS = '{"algorithmType":"proxytls"}';
    string internal constant CONDITIONS = '[{"op":"REVEAL_STRING","field":"$.count","reveal_id":"count"}]';
    // secp256k1 order / 2: higher s values are the malleable twin of a valid signature.
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// A circle on the map and the smallest magnitude that counts.
    struct Zone {
        int32 lat; // hundredths of a degree
        int32 lon; // hundredths of a degree
        uint16 radiusKm;
        uint8 mag; // tenths, 50 = M5.0
    }

    // ---- signature ------------------------------------------------------------------------

    /// Primus's attestation hash (see PrimusZKTLS.encodeAttestation).
    function hash(Attestation calldata a) internal pure returns (bytes32) {
        AttNetworkRequest calldata q = a.request;
        bytes memory resolves;
        for (uint256 i; i < a.reponseResolve.length; ++i) {
            AttNetworkResponseResolve calldata r = a.reponseResolve[i];
            resolves = bytes.concat(resolves, bytes(r.keyName), bytes(r.parseType), bytes(r.parsePath));
        }
        return keccak256(
            abi.encodePacked(
                a.recipient,
                keccak256(abi.encodePacked(q.url, q.header, q.method, q.body)),
                keccak256(resolves),
                a.data,
                a.attConditions,
                a.timestamp,
                a.additionParams
            )
        );
    }

    /// The signer of `digest`, refusing malformed and malleable signatures.
    function recover(bytes32 digest, bytes calldata sig) internal pure returns (address signer) {
        if (sig.length != 65) revert BadSignature();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if ((v != 27 && v != 28) || uint256(s) > HALF_N) revert BadSignature();
        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert BadSignature();
    }

    // ---- the read ---------------------------------------------------------------------------

    /// The proven number of quakes in `z` from the start of `fromDay` to the start of `toDay`
    /// (UTC days since 1970-01-01).
    function verifyCount(Attestation calldata a, address attestor, Zone memory z, uint32 fromDay, uint32 toDay)
        internal
        pure
        returns (uint256)
    {
        if (a.signatures.length != 1) revert SignatureCount();
        if (recover(hash(a), a.signatures[0]) != attestor) revert WrongAttestor();
        if (!_eq(a.request.url, url(z, fromDay, toDay)) || !_eq(a.request.method, "GET")) revert WrongRequest();
        string calldata h = a.request.header;
        if (!(_eq(h, "") || _eq(h, "{}")) || bytes(a.request.body).length != 0) revert WrongRequest();
        // What fills the key is decided by the conditions, so they are pinned exactly.
        if (!_eq(a.attConditions, CONDITIONS)) revert WrongConditions();
        if (!_eq(a.additionParams, PARAMS)) revert WrongParams();
        AttNetworkResponseResolve[] calldata rr = a.reponseResolve;
        if (
            rr.length != 1 || !_eq(rr[0].keyName, "count") || !_eq(rr[0].parsePath, "$.count")
                || !(bytes(rr[0].parseType).length == 0 || _eq(rr[0].parseType, "json"))
        ) revert WrongResolves();
        return _count(bytes(a.data));
    }

    function url(Zone memory z, uint32 fromDay, uint32 toDay) internal pure returns (string memory) {
        return string.concat(
            string.concat(BASE, "&starttime=", date(fromDay), "&endtime=", date(toDay)),
            string.concat("&latitude=", fixed2(z.lat), "&longitude=", fixed2(z.lon)),
            string.concat("&maxradiuskm=", dec(z.radiusKm), "&minmagnitude=", dec(z.mag / 10), ".", dec(z.mag % 10))
        );
    }

    /// Exactly `{"count":"123"}`.
    function _count(bytes memory d) private pure returns (uint256 v) {
        bytes memory pre = '{"count":"';
        uint256 n = d.length;
        if (n < pre.length + 3 || n > pre.length + 11 || d[n - 2] != '"' || d[n - 1] != "}") revert BadData();
        for (uint256 i; i < pre.length; ++i) {
            if (d[i] != pre[i]) revert BadData();
        }
        for (uint256 i = pre.length; i < n - 2; ++i) {
            uint8 c = uint8(d[i]);
            if (c < 48 || c > 57) revert BadData();
            v = v * 10 + (c - 48);
        }
    }

    // ---- text -------------------------------------------------------------------------------

    /// Hundredths as a decimal with two places: -12 is "-0.12".
    function fixed2(int32 v) internal pure returns (string memory) {
        uint256 u = v < 0 ? uint256(-int256(v)) : uint256(int256(v));
        return string.concat(v < 0 ? "-" : "", dec(u / 100), u % 100 < 10 ? ".0" : ".", dec(u % 100));
    }

    /// Days since 1970-01-01 as YYYY-MM-DD (Howard Hinnant's civil_from_days).
    function date(uint32 day) internal pure returns (string memory) {
        uint256 z = uint256(day) + 719468;
        uint256 era = z / 146097;
        uint256 doe = z - era * 146097;
        uint256 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        uint256 d = doy - (153 * mp + 2) / 5 + 1;
        uint256 m = mp < 10 ? mp + 3 : mp - 9;
        uint256 y = yoe + era * 400 + (m <= 2 ? 1 : 0);
        return string.concat(dec(y), m < 10 ? "-0" : "-", dec(m), d < 10 ? "-0" : "-", dec(d));
    }

    function dec(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 n;
        for (uint256 t = v; t > 0; t /= 10) ++n;
        bytes memory b = new bytes(n);
        for (; v > 0; v /= 10) b[--n] = bytes1(uint8(48 + v % 10));
        return string(b);
    }

    function _eq(string calldata a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
