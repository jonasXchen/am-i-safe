"use client"

import dynamic from "next/dynamic"
import { Button } from "@/components/ui/button"

const WalletMultiButtonDynamic = dynamic(
  async () => (await import("@solana/wallet-adapter-react-ui")).WalletMultiButton,
  { 
    ssr: false,
    loading: () => (
      <Button disabled className="h-11 px-6">
        Loading Wallet...
      </Button>
    )
  }
)

export function WalletButton({ className }: { className?: string }) {
  return <WalletMultiButtonDynamic className={className} />
}
