{-# LANGUAGE JavaScriptFFI #-}
module Driver where

import Control.Monad (unless)
import Control.Monad.IO.Class (liftIO)
import GHC
import GHC.Plugins (defaultFatalMessager, defaultFlushOut)
import GHC.Driver.Backend (interpreterBackend)
import GHC.Driver.Monad (getSession)
import GHC.Driver.Env (hscInterp)
import GHC.Runtime.Interpreter (evalIO)
import GHC.Wasm.Prim
import GHC.Utils.Exception (throwIO)
import System.Exit (ExitCode(..))

-- A fresh worker owns exactly one GHC session. GHC's bytecode interpreter
-- invokes Main.main in that session: no compiler server or external linker.
runSource :: JSString -> IO ()
runSource src = defaultErrorHandler defaultFatalMessager defaultFlushOut $
  runGhc (Just "/tmp/hslib/lib") $ do
    flags <- getSessionDynFlags
    setSessionDynFlags flags { backend = interpreterBackend, ghcLink = LinkInMemory,
                               ghcMode = CompManager, verbosity = 0 }
    let path = "/tmp/Main.hs"
    liftIO $ writeFile path (fromJSString src)
    t <- guessTarget path Nothing Nothing
    setTargets [t]
    result <- load LoadAllTargets
    unless (succeeded result) $ liftIO $ throwIO (ExitFailure 1)
    setContext [IIDecl $ simpleImportDecl $ mkModuleName "Main"]
    value <- compileExprRemote "Main.main"
    env <- getSession
    liftIO $ evalIO (hscInterp env) value

foreign export javascript "runSource" runSource :: JSString -> IO ()
