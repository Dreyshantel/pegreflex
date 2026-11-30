// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title RiskOracle
/// @notice Where off-chain neural-network inferences land on-chain.
/// @dev Deployed on the origin chain (Base Sepolia). Allow-listed reporter
///      agents post a depeg-risk score for an asset; every post emits
///      `RiskSignal`, which the Reactive contract on Lasna subscribes to.
///      The oracle holds no policy: deciding what a score *means* is the
///      Reactive contract's job.
contract RiskOracle {
    /// @param asset      Asset the score is about (indexed -> topic1)
    /// @param reporter   Agent that ran the model (indexed -> topic2)
    /// @param modelId    Hash of the model weights that produced the score (indexed -> topic3)
    /// @param scoreBps   Depeg probability in basis points, 0..10_000
    /// @param priceE8    Price the model observed, 8 decimals
    /// @param observedAt Block timestamp of the post (Base Sepolia: use time, not blocks)
    event RiskSignal(
        address indexed asset,
        address indexed reporter,
        bytes32 indexed modelId,
        uint256 scoreBps,
        uint256 priceE8,
        uint256 observedAt
    );
    event ReporterSet(address indexed reporter, bool allowed);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotReporter();
    error BadScore();
    error ZeroAddress();

    struct Signal {
        uint64 observedAt;
        uint16 scoreBps;
        uint128 priceE8;
        bytes32 modelId;
    }

    address public owner;
    mapping(address => bool) public isReporter;
    /// asset => reporter => latest signal
    mapping(address => mapping(address => Signal)) public latest;
    uint256 public signalCount;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address reporter_) {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        if (reporter_ != address(0)) {
            isReporter[reporter_] = true;
            emit ReporterSet(reporter_, true);
        }
    }

    function postSignal(address asset, uint16 scoreBps, uint128 priceE8, bytes32 modelId) external {
        if (!isReporter[msg.sender]) revert NotReporter();
        if (asset == address(0)) revert ZeroAddress();
        if (scoreBps > 10_000) revert BadScore();

        latest[asset][msg.sender] = Signal(uint64(block.timestamp), scoreBps, priceE8, modelId);
        unchecked {
            ++signalCount;
        }
        emit RiskSignal(asset, msg.sender, modelId, scoreBps, priceE8, block.timestamp);
    }

    function setReporter(address reporter, bool allowed) external onlyOwner {
        if (reporter == address(0)) revert ZeroAddress();
        isReporter[reporter] = allowed;
        emit ReporterSet(reporter, allowed);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }
}
