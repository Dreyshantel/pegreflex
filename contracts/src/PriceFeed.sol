// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title PriceFeed
/// @notice Chainlink-compatible price feed for the demo asset (8 decimals).
/// @dev Emits the same `AnswerUpdated` event and exposes the same
///      `latestRoundData()` as a Chainlink aggregator, so the Reactive
///      contract and the agent work unchanged against a real Chainlink feed.
///      In the demo, a market simulator pushes prices here.
contract PriceFeed {
    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);
    event UpdaterSet(address indexed updater, bool allowed);

    error NotUpdater();
    error NotOwner();

    uint8 public constant decimals = 8;
    string public description;
    address public owner;
    mapping(address => bool) public isUpdater;

    uint80 public latestRound;
    int256 public latestAnswer;
    uint256 public latestTimestamp;

    constructor(string memory description_) {
        owner = msg.sender;
        description = description_;
        isUpdater[msg.sender] = true;
        emit UpdaterSet(msg.sender, true);
    }

    function updateAnswer(int256 answer) external {
        if (!isUpdater[msg.sender]) revert NotUpdater();
        unchecked {
            ++latestRound;
        }
        latestAnswer = answer;
        latestTimestamp = block.timestamp;
        emit AnswerUpdated(answer, latestRound, block.timestamp);
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return (latestRound, latestAnswer, latestTimestamp, latestTimestamp, latestRound);
    }

    function setUpdater(address updater, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        isUpdater[updater] = allowed;
        emit UpdaterSet(updater, allowed);
    }
}
