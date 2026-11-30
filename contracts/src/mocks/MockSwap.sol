// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20Min} from "../interfaces/Minimal.sol";

/// @notice Fixed-rate swap desk for the demo. The owner (or the demo script)
///         moves the rate to simulate a depeg; the vault's exit price shows
///         how much value an early reaction saved.
contract MockSwap {
    address public owner;
    /// tokenIn => tokenOut => price of tokenIn in tokenOut, 8 decimals
    mapping(address => mapping(address => uint256)) public priceE8;

    event RateSet(address indexed tokenIn, address indexed tokenOut, uint256 priceE8);
    event Swapped(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut);

    constructor() {
        owner = msg.sender;
    }

    function setRate(address tokenIn, address tokenOut, uint256 priceE8_) external {
        require(msg.sender == owner, "owner");
        priceE8[tokenIn][tokenOut] = priceE8_;
        emit RateSet(tokenIn, tokenOut, priceE8_);
    }

    function quote(address tokenIn, address tokenOut, uint256 amountIn) public view returns (uint256) {
        return (amountIn * priceE8[tokenIn][tokenOut]) / 1e8;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut) external returns (uint256 amountOut) {
        amountOut = quote(tokenIn, tokenOut, amountIn);
        require(amountOut > 0, "no rate");
        require(amountOut >= minOut, "slippage");
        require(IERC20Min(tokenIn).transferFrom(msg.sender, address(this), amountIn), "in");
        require(IERC20Min(tokenOut).transfer(msg.sender, amountOut), "out");
        emit Swapped(msg.sender, tokenIn, tokenOut, amountIn, amountOut);
    }
}
