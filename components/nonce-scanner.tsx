"use client"

// Solana Durable Nonce Transaction Scanner
import { useState, useCallback } from "react"
import { useWallet } from "@solana/wallet-adapter-react"
import { WalletButton } from "@/components/wallet-button"
import { ParsedTransactionWithMeta, PublicKey, Connection } from "@solana/web3.js"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Input } from "@/components/ui/input"
import { Loader2, ExternalLink, Search, Wallet, Clock, Hash, CheckCircle2, AlertCircle, Settings } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"

// Default Solana Mainnet RPC
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com"

interface NonceTransaction {
  signature: string
  blockTime: number | null
  type: "advance" | "authorize" | "create" | "withdraw" | "signed"
  nonceAccount?: string
}

interface ScanSummary {
  totalScanned: number
  nonceTransactions: number
  oldestTxTime: number | null
  newestTxTime: number | null
}

const NONCE_PROGRAM_ID = "11111111111111111111111111111111"
const ADVANCE_NONCE_ACCOUNT_IX = 4
const WITHDRAW_NONCE_IX = 5
const AUTHORIZE_NONCE_IX = 7
const CREATE_NONCE_IX = 10

function isNonceInstruction(
  instruction: { programId: PublicKey; data?: string },
  ixType: number
): boolean {
  if (instruction.programId.toBase58() !== NONCE_PROGRAM_ID) return false
  if (!instruction.data) return false
  
  try {
    const data = Buffer.from(instruction.data, "base64")
    return data.length > 0 && data[0] === ixType
  } catch {
    return false
  }
}

function analyzeTransaction(
  tx: ParsedTransactionWithMeta,
  walletAddress: string
): NonceTransaction | null {
  if (!tx.meta || !tx.transaction.message.instructions) return null

  const instructions = tx.transaction.message.instructions
  
  for (const ix of instructions) {
    // Check for parsed instructions (system program)
    if ("parsed" in ix && ix.program === "system") {
      const type = ix.parsed?.type
      
      if (type === "advanceNonceAccount") {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "advance",
          nonceAccount: ix.parsed?.info?.nonceAccount,
        }
      }
      
      if (type === "createNonceAccount" || type === "initializeNonceAccount") {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "create",
          nonceAccount: ix.parsed?.info?.nonceAccount,
        }
      }
      
      if (type === "withdrawNonceAccount") {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "withdraw",
          nonceAccount: ix.parsed?.info?.nonceAccount,
        }
      }
      
      if (type === "authorizeNonceAccount") {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "authorize",
          nonceAccount: ix.parsed?.info?.nonceAccount,
        }
      }
    }
    
    // Check for unparsed instructions
    if ("data" in ix && "programId" in ix) {
      if (isNonceInstruction(ix, ADVANCE_NONCE_ACCOUNT_IX)) {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "advance",
        }
      }
      if (isNonceInstruction(ix, CREATE_NONCE_IX)) {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "create",
        }
      }
      if (isNonceInstruction(ix, WITHDRAW_NONCE_IX)) {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "withdraw",
        }
      }
      if (isNonceInstruction(ix, AUTHORIZE_NONCE_IX)) {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "authorize",
        }
      }
    }
  }

  // Check if wallet signed a transaction that uses a durable nonce
  // Look for advanceNonceAccount as the first instruction (common pattern for durable nonce txs)
  if (instructions.length > 0) {
    const firstIx = instructions[0]
    if ("parsed" in firstIx && firstIx.program === "system" && firstIx.parsed?.type === "advanceNonceAccount") {
      // This wallet signed a transaction that advanced a nonce (using durable nonce)
      const signers = tx.transaction.message.accountKeys
        .filter((key) => key.signer)
        .map((key) => key.pubkey.toBase58())
      
      if (signers.includes(walletAddress) && tx.transaction.signatures[0]) {
        return {
          signature: tx.transaction.signatures[0],
          blockTime: tx.blockTime,
          type: "signed",
          nonceAccount: firstIx.parsed?.info?.nonceAccount,
        }
      }
    }
  }

  return null
}



export function NonceScanner() {
  const { publicKey, connected } = useWallet()
  const [scanning, setScanning] = useState(false)
  const [transactions, setTransactions] = useState<NonceTransaction[]>([])
  const [summary, setSummary] = useState<ScanSummary | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [customRpc, setCustomRpc] = useState("")

  const scanTransactions = useCallback(async () => {
    if (!publicKey) return

    setScanning(true)
    setTransactions([])
    setSummary(null)
    setProgress(0)
    setError(null)

    try {
      const walletAddress = publicKey.toBase58()
      const nonceTransactions: NonceTransaction[] = []
      let before: string | undefined
      let totalScanned = 0
      let oldestTxTime: number | null = null
      let newestTxTime: number | null = null
      
      // Fetch signatures in batches
      const maxSignatures = 1000 // Limit to recent transactions
      const batchSize = 50 // Smaller batch size for public RPCs

      // Create connection - use custom RPC if provided, otherwise default
      const rpcEndpoint = customRpc.trim() || DEFAULT_RPC
      const connection = new Connection(rpcEndpoint, { commitment: "confirmed" })
      
      // Test connection
      try {
        await connection.getSlot()
      } catch (err) {
        throw new Error(`Failed to connect to RPC: ${rpcEndpoint}. Please check the endpoint or try a different one.`)
      }

      while (totalScanned < maxSignatures) {
        const signatures = await connection.getSignaturesForAddress(
          publicKey,
          { limit: batchSize, before },
          "confirmed"
        )

        if (signatures.length === 0) break

        // Update time range
        for (const sig of signatures) {
          if (sig.blockTime) {
            if (!oldestTxTime || sig.blockTime < oldestTxTime) {
              oldestTxTime = sig.blockTime
            }
            if (!newestTxTime || sig.blockTime > newestTxTime) {
              newestTxTime = sig.blockTime
            }
          }
        }

        // Fetch transaction details in smaller batches
        const sigBatches: string[][] = []
        for (let i = 0; i < signatures.length; i += 5) {
          sigBatches.push(signatures.slice(i, i + 5).map((s) => s.signature))
        }

        for (const batch of sigBatches) {
          try {
            const txs = await connection.getParsedTransactions(batch, {
              maxSupportedTransactionVersion: 0,
            })

            for (const tx of txs) {
              if (!tx) continue
              
              const nonceTx = analyzeTransaction(tx, walletAddress)
              if (nonceTx) {
                nonceTransactions.push(nonceTx)
                setTransactions([...nonceTransactions])
              }
            }
            
            // Small delay to avoid rate limiting
            await new Promise(resolve => setTimeout(resolve, 100))
          } catch (err) {
            // Silently continue on error
          }
        }

        totalScanned += signatures.length
        setProgress(Math.min((totalScanned / maxSignatures) * 100, 100))
        before = signatures[signatures.length - 1].signature
      }

      setSummary({
        totalScanned,
        nonceTransactions: nonceTransactions.length,
        oldestTxTime,
        newestTxTime,
      })
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Unknown error"
      if (errorMessage.includes("403") || errorMessage.includes("rate") || errorMessage.includes("API key")) {
        setError("RPC endpoint returned an access error. Please enter a custom RPC endpoint from Helius, QuickNode, or Alchemy (free tiers available).")
      } else {
        setError(`Failed to scan: ${errorMessage}`)
      }
    } finally {
      setScanning(false)
      setProgress(100)
    }
  }, [publicKey, customRpc])

  const formatDate = (timestamp: number | null) => {
    if (!timestamp) return "Unknown"
    return new Date(timestamp * 1000).toLocaleString()
  }

  const formatDateShort = (timestamp: number | null) => {
    if (!timestamp) return "Unknown"
    return new Date(timestamp * 1000).toLocaleDateString()
  }

  const getTypeLabel = (type: NonceTransaction["type"]) => {
    switch (type) {
      case "advance":
        return "Nonce Advance"
      case "create":
        return "Nonce Create"
      case "withdraw":
        return "Nonce Withdraw"
      case "authorize":
        return "Nonce Authorize"
      case "signed":
        return "Signed (Durable Nonce)"
    }
  }

  const getTypeColor = (type: NonceTransaction["type"]) => {
    switch (type) {
      case "advance":
        return "text-primary"
      case "create":
        return "text-emerald-400"
      case "withdraw":
        return "text-orange-400"
      case "authorize":
        return "text-cyan-400"
      case "signed":
        return "text-pink-400"
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        {/* Header */}
        <div className="text-center mb-12">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary text-sm font-medium mb-4">
            <Hash className="h-4 w-4" />
            Solana Durable Nonce Scanner
          </div>
          <h1 className="text-4xl md:text-5xl font-bold text-foreground mb-4 text-balance">
            Check Your Durable Nonce Transactions
          </h1>
          <p className="text-muted-foreground text-lg max-w-2xl mx-auto text-pretty">
            Connect your Solana wallet to scan your transaction history for any durable nonce related activity including creates, advances, and signed transactions.
          </p>
        </div>

        {/* Wallet Connection */}
        <Card className="mb-8 border-border bg-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-card-foreground">
              <Wallet className="h-5 w-5 text-primary" />
              Wallet Connection
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Connect your Solana wallet to begin scanning. Read-only - no signing required.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col sm:flex-row items-center gap-4">
              <WalletButton className="!bg-primary !text-primary-foreground hover:!bg-primary/90 !rounded-lg !h-11 !px-6 !font-medium" />
              {connected && publicKey && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  <span className="font-mono">
                    {publicKey.toBase58().slice(0, 4)}...{publicKey.toBase58().slice(-4)}
                  </span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* RPC Endpoint Input */}
        <div className="mb-8 p-4 rounded-lg border border-border bg-card">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground shrink-0">
              <Settings className="h-4 w-4" />
              <span>RPC Endpoint:</span>
            </div>
            <div className="flex-1 flex gap-2">
              <Input
                type="url"
                placeholder="https://api.mainnet-beta.solana.com (default)"
                value={customRpc}
                onChange={(e) => setCustomRpc(e.target.value)}
                className="bg-secondary border-border text-foreground placeholder:text-muted-foreground font-mono text-sm"
              />
              {customRpc && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCustomRpc("")}
                  className="shrink-0"
                >
                  Reset
                </Button>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-2">
            Using: <span className="font-mono">{customRpc || "api.mainnet-beta.solana.com"}</span>
            {!customRpc && " (Solana Mainnet)"}
            <span className="block mt-1 text-muted-foreground/80">
              Tip: If scanning fails due to rate limits, use a dedicated RPC from Helius, QuickNode, or Alchemy.
            </span>
          </p>
        </div>

        {/* Scan Button */}
        {connected && (
          <div className="mb-8">
            <Button
              onClick={scanTransactions}
              disabled={scanning}
              size="lg"
              className="w-full sm:w-auto bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {scanning ? (
                <>
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  Scanning... {Math.round(progress)}%
                </>
              ) : (
                <>
                  <Search className="mr-2 h-5 w-5" />
                  Scan for Durable Nonce Transactions
                </>
              )}
            </Button>
          </div>
        )}

        {/* Progress Bar */}
        {scanning && (
          <div className="mb-8">
            <div className="h-2 bg-secondary rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {/* Error Display */}
        {error && (
          <Alert variant="destructive" className="mb-8">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Summary Stats */}
        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
            <Card className="bg-card border-border">
              <CardContent className="pt-6">
                <div className="text-2xl font-bold text-primary">{summary.totalScanned}</div>
                <div className="text-sm text-muted-foreground">Transactions Scanned</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border">
              <CardContent className="pt-6">
                <div className="text-2xl font-bold text-primary">{summary.nonceTransactions}</div>
                <div className="text-sm text-muted-foreground">Nonce Transactions</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border">
              <CardContent className="pt-6">
                <div className="text-sm font-bold text-card-foreground">{formatDateShort(summary.oldestTxTime)}</div>
                <div className="text-sm text-muted-foreground">Oldest Scanned</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border">
              <CardContent className="pt-6">
                <div className="text-sm font-bold text-card-foreground">{formatDateShort(summary.newestTxTime)}</div>
                <div className="text-sm text-muted-foreground">Newest Scanned</div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Results */}
        {(transactions.length > 0 || (summary && summary.nonceTransactions === 0)) && (
          <Card className="bg-card border-border">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-card-foreground">
                <Clock className="h-5 w-5 text-primary" />
                Durable Nonce Transactions
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {transactions.length > 0
                  ? `Found ${transactions.length} transaction${transactions.length !== 1 ? "s" : ""} related to durable nonces`
                  : "No durable nonce transactions found in the scanned history"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {transactions.length > 0 ? (
                <ScrollArea className="h-[400px] pr-4">
                  <div className="space-y-3">
                    {transactions.map((tx, index) => (
                      <div
                        key={tx.signature}
                        className="flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-lg bg-secondary/50 border border-border hover:bg-secondary/70 transition-colors gap-3"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`text-sm font-medium ${getTypeColor(tx.type)}`}>
                              {getTypeLabel(tx.type)}
                            </span>
                            <span className="text-xs text-muted-foreground">#{index + 1}</span>
                          </div>
                          <div className="font-mono text-xs text-muted-foreground truncate mb-1">
                            {tx.signature}
                          </div>
                          {tx.nonceAccount && (
                            <div className="text-xs text-muted-foreground">
                              Nonce: {tx.nonceAccount.slice(0, 8)}...{tx.nonceAccount.slice(-8)}
                            </div>
                          )}
                          <div className="text-xs text-muted-foreground mt-1">
                            {formatDate(tx.blockTime)}
                          </div>
                        </div>
                        <a
                          href={`https://explorer.solana.com/tx/${tx.signature}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary/10 text-primary hover:bg-primary/20 transition-colors text-sm font-medium whitespace-nowrap"
                        >
                          View on Explorer
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              ) : (
                <div className="text-center py-12 text-muted-foreground">
                  <CheckCircle2 className="h-12 w-12 mx-auto mb-4 text-primary/50" />
                  <p>No durable nonce transactions found in your recent transaction history.</p>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Info Section */}
        {!connected && (
          <Card className="bg-card border-border mt-8">
            <CardHeader>
              <CardTitle className="text-card-foreground">What are Durable Nonces?</CardTitle>
            </CardHeader>
            <CardContent className="text-muted-foreground space-y-3">
              <p>
                Durable nonces on Solana allow transactions to be signed offline and submitted later,
                bypassing the typical blockhash expiration. They&apos;re commonly used for:
              </p>
              <ul className="list-disc list-inside space-y-1 pl-2">
                <li>Multi-signature wallets requiring offline signing</li>
                <li>Scheduled or delayed transactions</li>
                <li>Cold wallet transactions</li>
                <li>Hardware wallet signing flows</li>
              </ul>
              <p className="text-sm">
                This tool scans your transaction history to find any transactions involving durable nonce
                operations or transactions you&apos;ve signed that used a durable nonce.
              </p>
            </CardContent>
          </Card>
        )}

        {/* Footer */}
        <div className="mt-12 text-center text-sm text-muted-foreground">
          <p>Scans up to 1,000 recent transactions from your connected wallet.</p>
        </div>
      </div>
    </div>
  )
}
