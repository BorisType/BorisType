using System.Text;
using System.Text.RegularExpressions;

namespace BorisType.CliTransport;

// Constructs a single relational projection. Only identifiers and scalar literals come from input tokens.
internal sealed class CatalogSelect
{
    private static readonly Regex Token = new(
        """[ \t\r\n]+|[A-Za-z_][A-Za-z_0-9]*|-?[0-9]+|'[\p{L}\p{N}_. :@-]*'|[,.=]""",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);
    private static readonly HashSet<string> Keywords = new(
        ["SELECT", "FROM", "AS", "JOIN", "INNER", "LEFT", "OUTER", "ON", "WHERE", "AND", "ORDER", "BY", "ASC", "DESC"],
        StringComparer.OrdinalIgnoreCase);
    private readonly List<string> tokens = [];
    private readonly HashSet<string> sources = new(StringComparer.Ordinal);
    private readonly HashSet<string> qualifiers = new(StringComparer.Ordinal);
    private int index;
    private string? Current => index < tokens.Count ? tokens[index] : null;

    internal static string? Render(string query)
    {
        if (query.Length > 65536 || !query.StartsWith("sql:", StringComparison.OrdinalIgnoreCase)) return null;
        var parser = new CatalogSelect();
        int end = 4;
        foreach (Match token in Token.Matches(query, end))
        {
            if (token.Index != end || parser.tokens.Count >= 1024) return null;
            end += token.Length;
            if (!char.IsWhiteSpace(query[token.Index])) parser.tokens.Add(token.Value);
        }
        if (end != query.Length) return null;
        try { return parser.Select(); }
        catch (FormatException) { return null; }
    }

    private bool Take(string token)
    {
        if (!string.Equals(Current, token, StringComparison.OrdinalIgnoreCase)) return false;
        index++;
        return true;
    }

    private void Need(string token)
    {
        if (!Take(token)) throw new FormatException();
    }

    private static string Quote(string name) => "\"" + name + "\"";
    private static bool IsName(string? token) => token is { Length: >= 1 and <= 128 } &&
        (char.IsAsciiLetter(token[0]) || token[0] == '_') && !Keywords.Contains(token);

    private string Name()
    {
        if (!IsName(Current)) throw new FormatException();
        return tokens[index++];
    }

    private string? Alias() => Take("AS") || IsName(Current) ? Name() : null;

    private string Column(out string? qualifier)
    {
        var name = Name();
        qualifier = null;
        if (!Take(".")) return Quote(name);
        qualifier = name;
        qualifiers.Add(name);
        return Quote(name) + "." + Quote(Name());
    }

    private string Source(out string reference)
    {
        var table = Name();
        var prefix = "";
        if (Take("."))
        {
            var schema = table.ToLowerInvariant();
            if (schema is not ("dbo" or "public")) throw new FormatException();
            prefix = Quote(schema) + ".";
            table = Name();
        }
        var alias = Alias();
        reference = alias ?? table;
        if (!sources.Add(reference)) throw new FormatException();
        return prefix + Quote(table) + (alias == null ? "" : " AS " + Quote(alias));
    }

    private string Literal()
    {
        var value = Current ?? throw new FormatException();
        if (!(value[0] == '\'' ? value.Length <= 4098 : (char.IsAsciiDigit(value[0]) || value[0] == '-') && value.Length <= 21))
            throw new FormatException();
        index++;
        return value;
    }

    private string Select()
    {
        Need("SELECT");
        var result = new StringBuilder("sql:SELECT ");
        var count = 0;
        do
        {
            if (++count > 128) throw new FormatException();
            if (count > 1) result.Append(", ");
            result.Append(Column(out _));
            var alias = Alias();
            if (alias != null) result.Append(" AS ").Append(Quote(alias));
        } while (Take(","));
        Need("FROM");
        result.Append(" FROM ").Append(Source(out _));

        for (int joins = 0; Current is not null; joins++)
        {
            var left = Take("LEFT");
            if (left) Take("OUTER");
            bool inner = !left && Take("INNER");
            if (!Take("JOIN"))
            {
                if (left || inner) throw new FormatException();
                break;
            }
            if (joins == 8) throw new FormatException();
            result.Append(left ? " LEFT JOIN " : " JOIN ").Append(Source(out var joined));
            Need("ON");
            var first = Column(out var a);
            Need("=");
            var second = Column(out var b);
            if (a == null || b == null || a == b || (a != joined && b != joined) || !sources.Contains(a) || !sources.Contains(b))
                throw new FormatException();
            result.Append(" ON ").Append(first).Append(" = ").Append(second);
        }

        if (Take("WHERE"))
        {
            for (int predicates = 0; ; predicates++)
            {
                if (predicates == 16) throw new FormatException();
                result.Append(predicates == 0 ? " WHERE " : " AND ").Append(Column(out _));
                Need("=");
                result.Append(" = ").Append(Literal());
                if (!Take("AND")) break;
            }
        }
        if (Take("ORDER"))
        {
            Need("BY");
            count = 0;
            do
            {
                if (++count > 32) throw new FormatException();
                result.Append(count == 1 ? " ORDER BY " : ", ").Append(Column(out _));
                if (Take("DESC")) result.Append(" DESC");
                else if (Take("ASC")) result.Append(" ASC");
            } while (Take(","));
        }
        if (Current != null || !qualifiers.IsSubsetOf(sources)) throw new FormatException();
        return result.ToString();
    }
}
