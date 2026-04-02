"use client"

import { useMemo, useState, type ReactNode } from "react"
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react"
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui"
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets"

import "@solana/wallet-adapter-react-ui/styles.css"

// Public RPC endpoints - using multiple fallbacks
const RPC_ENDPOINTS = [
  "https://solana-mainnet.g.alchemy.com/v2/demo", // Alchemy demo
  "https://rpc.ankr.com/solana", // Ankr public
  "https://api.mainnet-beta.solana.com", // Official (fallback)
]

export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const [endpointIndex, setEndpointIndex] = useState(0)
  
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    []
  )

  const endpoint = RPC_ENDPOINTS[endpointIndex]

  return (
    <ConnectionProvider 
      endpoint={endpoint}
      config={{ commitment: "confirmed" }}
    >
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  )
}
