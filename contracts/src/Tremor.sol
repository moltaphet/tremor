// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {QuakeProof, Attestation} from "./QuakeProof.sol";

interface IERC20 {
    function transfer(address to, uint256 v) external returns (bool);
    function transferFrom(address from, address to, uint256 v) external returns (bool);
}

/// Earthquake cover that pays itself out.
///
/// A buyer draws a circle on the map and picks a magnitude, a number of days and a payout. The
/// price comes from history: a Primus proof of how many such quakes USGS lists in that circle over
/// the last ten years. If a proof later shows one or more inside the cover dates, the payout goes
/// to the buyer. There is no adjuster, no form, and no question of what was damaged.
///
/// The other side is a pool. Anyone can add to it and earns the premiums, and it pays the claims.
///
/// Known limit: the price assumes the next days look like the last ten years. Aftershocks break
/// that assumption, so cover bought right after a large quake is underpriced.
contract Tremor {
    using QuakeProof for Attestation;

    enum State {
        None,
        Active,
        Paid,
        Expired
    }

    struct Policy {
        address holder;
        uint96 payout;
        uint96 premium;
        uint32 fromDay; // first covered UTC day, days since 1970-01-01
        uint32 toDay; // cover ends as this day begins
        State state;
        QuakeProof.Zone zone;
    }

    error Bad();
    error WrongState();
    error NotRecipient();
    error StaleProof();
    error TooShaky(); // so many quakes that the premium would be over half the payout
    error PriceMoved();
    error PoolTooSmall();
    error NoQuake();
    error TooEarly();
    error TooLate();

    event Added(address indexed who, uint256 amount, uint256 shares);
    event Removed(address indexed who, uint256 amount, uint256 shares);
    event Bought(uint256 indexed id, address indexed holder, uint256 payout, uint256 premium, uint256 history);
    event Paid(uint256 indexed id, address indexed holder, uint256 payout, uint256 quakes);
    event Expired(uint256 indexed id);

    uint32 public constant HISTORY_DAYS = 3650;
    uint64 public constant MAX_AGE = 1 hours; // how old a price proof may be
    uint32 public constant CLAIM_DAYS = 7; // after cover ends, time for USGS to review and for a claim
    uint256 public constant LOAD_BPS = 13_000; // expected loss x 1.3
    uint256 public constant FLOOR_BPS = 100; // plus 1% of the payout
    uint256 public constant MAX_PREMIUM_BPS = 5_000;
    uint256 public constant MAX_ONE_BPS = 2_000; // one policy, as a share of the pool
    uint256 public constant MAX_ALL_BPS = 8_000; // all open policies together
    uint256 public constant MIN_AMOUNT = 1e18;

    IERC20 public immutable token;
    address public immutable attestor;

    uint256 public assets; // everything the pool holds, premiums included
    uint256 public locked; // payouts of open policies
    uint256 public totalShares;
    mapping(address => uint256) public sharesOf;
    Policy[] internal _policies;

    constructor(IERC20 token_, address attestor_) {
        if (address(token_) == address(0) || attestor_ == address(0)) revert Bad();
        token = token_;
        attestor = attestor_;
    }

    // ---- the pool ---------------------------------------------------------------------------

    function add(uint256 amount) external returns (uint256 shares) {
        if (amount < MIN_AMOUNT) revert Bad();
        shares = totalShares == 0 ? amount : amount * totalShares / assets;
        if (shares == 0) revert Bad();
        assets += amount;
        totalShares += shares;
        sharesOf[msg.sender] += shares;
        emit Added(msg.sender, amount, shares);
        if (!token.transferFrom(msg.sender, address(this), amount)) revert Bad();
    }

    /// Leaving is priced as if every open policy will be paid. Otherwise the first to leave after a
    /// quake, before anyone claims, would push the loss onto those who stay.
    function remove(uint256 shares) external returns (uint256 amount) {
        if (shares == 0 || shares > sharesOf[msg.sender]) revert Bad();
        amount = (assets - locked) * shares / totalShares;
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        assets -= amount;
        if (locked * 10_000 > assets * MAX_ALL_BPS) revert PoolTooSmall();
        emit Removed(msg.sender, amount, shares);
        if (!token.transfer(msg.sender, amount)) revert Bad();
    }

    // ---- cover ------------------------------------------------------------------------------

    /// What `payout` over `days_` costs when the last ten years had `history` such quakes.
    /// history x days / 3650 is the expected number of quakes, which is never less than the chance
    /// of at least one, so it errs in the pool's favour.
    function premiumFor(uint256 payout, uint256 history, uint256 days_) public pure returns (uint256 premium) {
        premium = payout * (history * days_ * LOAD_BPS + FLOOR_BPS * HISTORY_DAYS) / (uint256(HISTORY_DAYS) * 10_000);
        if (premium * 10_000 > payout * MAX_PREMIUM_BPS) revert TooShaky();
    }

    /// Buys cover that starts at the next UTC midnight, so nobody can buy after feeling a quake.
    /// `a` proves the history that ends on `historyDay`, today or yesterday, and must have been made
    /// for the caller within the hour.
    function buy(
        QuakeProof.Zone calldata z,
        uint16 days_,
        uint96 payout,
        uint256 maxPremium,
        uint32 historyDay,
        Attestation calldata a
    ) external returns (uint256 id) {
        if (z.lat < -9000 || z.lat > 9000 || z.lon < -18000 || z.lon > 18000) revert Bad();
        // Below M4.5 the USGS list is not complete worldwide, so a count would mean little.
        if (z.radiusKm < 50 || z.radiusKm > 1000 || z.mag < 45 || z.mag > 90) revert Bad();
        if (days_ == 0 || days_ > 90 || payout < MIN_AMOUNT) revert Bad();
        if (historyDay > today() || historyDay + 1 < today()) revert Bad();
        if (a.recipient != msg.sender) revert NotRecipient();
        uint256 t = a.timestamp / 1000;
        if (t + MAX_AGE < block.timestamp || t > block.timestamp + 60) revert StaleProof();

        uint256 history = a.verifyCount(attestor, z, historyDay - HISTORY_DAYS, historyDay);
        uint256 premium = premiumFor(payout, history, days_);
        if (premium > maxPremium) revert PriceMoved();
        // Limits are measured before the premium comes in.
        if (uint256(payout) * 10_000 > assets * MAX_ONE_BPS) revert PoolTooSmall();
        locked += payout;
        if (locked * 10_000 > assets * MAX_ALL_BPS) revert PoolTooSmall();
        assets += premium;

        id = _policies.length;
        uint32 from = today() + 1;
        _policies.push(Policy(msg.sender, payout, uint96(premium), from, from + days_, State.Active, z));
        emit Bought(id, msg.sender, payout, premium, history);
        if (!token.transferFrom(msg.sender, address(this), premium)) revert Bad();
    }

    /// Pays the holder, given a proof that at least one quake fell inside the cover. Anyone may
    /// submit it, as soon as USGS has reviewed the quake; the money only goes to the holder.
    function claim(uint256 id, Attestation calldata a) external {
        Policy storage p = _get(id);
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp >= deadline(id)) revert TooLate();
        uint256 quakes = a.verifyCount(attestor, p.zone, p.fromDay, p.toDay);
        if (quakes == 0) revert NoQuake();
        p.state = State.Paid;
        locked -= p.payout;
        assets -= p.payout;
        emit Paid(id, p.holder, p.payout, quakes);
        if (!token.transfer(p.holder, p.payout)) revert Bad();
    }

    /// Frees the pool's money once the claim window has closed. Anyone can call it.
    function expire(uint256 id) external {
        Policy storage p = _get(id);
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp < deadline(id)) revert TooEarly();
        p.state = State.Expired;
        locked -= p.payout;
        emit Expired(id);
    }

    // ---- views ------------------------------------------------------------------------------

    function count() external view returns (uint256) {
        return _policies.length;
    }

    function get(uint256 id) external view returns (Policy memory) {
        return _get(id);
    }

    function today() public view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }

    function deadline(uint256 id) public view returns (uint256) {
        return (uint256(_get(id).toDay) + CLAIM_DAYS) * 1 days;
    }

    function _get(uint256 id) private view returns (Policy storage) {
        if (id >= _policies.length) revert Bad();
        return _policies[id];
    }
}
