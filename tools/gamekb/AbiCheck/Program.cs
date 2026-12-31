using System;
using System.IO;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace AbiCheck
{
    internal static class Program
    {
        private static readonly JsonSerializerOptions JsonOpts = new JsonSerializerOptions
        {
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        };

        public static int Main(string[] args)
        {
            var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
            Console.OutputEncoding = utf8NoBom;

            try
            {
                if (!TryParseArgs(args, out var opt, out var err))
                {
                    Console.Error.WriteLine(err);
                    PrintUsage();
                    return 2;
                }

                object output;
                if (opt.TargetPath != null)
                {
                    output = AbiScanner.Scan(opt.TargetPath, opt.InteropDir, opt.CoreDir, opt.DotnetDir);
                }
                else
                {
                    output = HookVerifier.Verify(opt.ContractPath, opt.InteropDir, opt.CoreDir, opt.DotnetDir, opt.MetadataPath);
                }

                var json = JsonSerializer.Serialize(output, JsonOpts);
                using var stdout = Console.OpenStandardOutput();
                using var writer = new StreamWriter(stdout, utf8NoBom, 8192, leaveOpen: true);
                writer.WriteLine(json);
                writer.Flush();
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"{ex.GetType().Name}: {ex.Message}");
                return 2;
            }
        }

        private static bool TryParseArgs(string[] args, out CliOptions opt, out string error)
        {
            opt = new CliOptions();
            error = null;

            for (int i = 0; i < args.Length; i++)
            {
                var arg = args[i];
                string NextVal()
                {
                    if (i + 1 >= args.Length)
                        throw new ArgumentException($"Missing value for {arg}");
                    return args[++i];
                }

                switch (arg)
                {
                    case "--target":
                        opt.TargetPath = NextVal();
                        break;
                    case "--verify-contract":
                        opt.ContractPath = NextVal();
                        break;
                    case "--interop":
                        opt.InteropDir = NextVal();
                        break;
                    case "--core":
                        opt.CoreDir = NextVal();
                        break;
                    case "--dotnet":
                        opt.DotnetDir = NextVal();
                        break;
                    case "--metadata":
                        opt.MetadataPath = NextVal();
                        break;
                    default:
                        error = $"Unknown argument: {arg}";
                        return false;
                }
            }

            bool hasTarget = !string.IsNullOrWhiteSpace(opt.TargetPath);
            bool hasContract = !string.IsNullOrWhiteSpace(opt.ContractPath);
            if (hasTarget == hasContract)
            {
                error = "Must specify exactly one of --target or --verify-contract.";
                return false;
            }
            if (string.IsNullOrWhiteSpace(opt.InteropDir) || !Directory.Exists(opt.InteropDir))
            {
                error = $"Missing or invalid --interop directory: {opt.InteropDir}";
                return false;
            }
            if (string.IsNullOrWhiteSpace(opt.CoreDir) || !Directory.Exists(opt.CoreDir))
            {
                error = $"Missing or invalid --core directory: {opt.CoreDir}";
                return false;
            }
            if (string.IsNullOrWhiteSpace(opt.DotnetDir) || !Directory.Exists(opt.DotnetDir))
            {
                error = $"Missing or invalid --dotnet directory: {opt.DotnetDir}";
                return false;
            }
            if (hasTarget && !File.Exists(opt.TargetPath))
            {
                error = $"Target file not found: {opt.TargetPath}";
                return false;
            }
            if (hasContract && !File.Exists(opt.ContractPath))
            {
                error = $"Contract file not found: {opt.ContractPath}";
                return false;
            }
            if (!string.IsNullOrWhiteSpace(opt.MetadataPath) && !File.Exists(opt.MetadataPath))
            {
                error = $"Metadata file not found: {opt.MetadataPath}";
                return false;
            }
            return true;
        }

        private static void PrintUsage()
        {
            Console.Error.WriteLine("Usage:");
            Console.Error.WriteLine("  AbiCheck --target <dll|zip> --interop <dir> --core <dir> --dotnet <dir>");
            Console.Error.WriteLine("  AbiCheck --verify-contract <jsonPath> --interop <dir> --core <dir> --dotnet <dir> [--metadata <path>]");
        }

        private sealed class CliOptions
        {
            public string TargetPath;
            public string ContractPath;
            public string InteropDir;
            public string CoreDir;
            public string DotnetDir;
            public string MetadataPath;
        }
    }
}
